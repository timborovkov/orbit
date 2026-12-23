import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { parseEnv } from '@/lib/env';
import { parseObservabilityEnv, resolveTracesSampleRate } from '@/lib/observability/env';
import { reportFailure } from '@/lib/observability/errors';
import {
  applyOpenRouterCostToSpan,
  generationCostAttributes,
  langfuseMetadataAttributes,
  openRouterCostUsd,
} from '@/lib/observability/langfuse-attributes';
import {
  redactSentryEvent,
  redactSentrySpan,
  redactString,
  redactValue,
  safeOrbitTags,
  sanitizeError,
} from '@/lib/observability/redact';
import {
  ensureTelemetryContext,
  flushTelemetry,
  getTestSpans,
  installTestTelemetry,
  parentSpanViaActiveContext,
  resetTestTelemetry,
  traceModelCall,
} from '@/lib/observability/telemetry';
import { parseWorkerEnv } from '@/lib/worker-env';

const production = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://user:password@database.example.com/orbit',
  APP_URL: 'https://orbit.example.com',
  ORBIT_ADMIN_EMAIL: 'admin@example.com',
  ORBIT_ADMIN_PASSWORD: 'test-only-password-123456',
};

const sessionId = 'b5357382-f3e5-45af-bbd2-0557ae15c534';
const agentId = '59ba5d9b-ad62-4324-8669-8bc33edf3a6d';
const configurationId = '5eef28f6-3f4e-4242-9218-e68345374052';
const jobId = '0c6d2e1a-4b5f-4c8d-9e0a-1b2c3d4e5f60';
const session = { id: sessionId, agentId, configurationId, kind: 'mission' };
const observabilityKeys = [
  'SENTRY_DSN',
  'NEXT_PUBLIC_SENTRY_DSN',
  'SENTRY_TRACES_SAMPLE_RATE',
  'NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE',
  'SENTRY_AUTH_TOKEN',
  'SENTRY_ORG',
  'SENTRY_PROJECT',
  'LANGFUSE_PUBLIC_KEY',
  'LANGFUSE_SECRET_KEY',
  'LANGFUSE_BASE_URL',
  'LANGFUSE_CAPTURE_CONTENT',
] as const;

let previousObservability: Array<[string, string | undefined]>;

beforeEach(() => {
  previousObservability = observabilityKeys.map((key) => [key, process.env[key]]);
  for (const key of observabilityKeys) delete process.env[key];
});

afterEach(async () => {
  await resetTestTelemetry();
  for (const [key, value] of previousObservability) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('observability env validation', () => {
  test('treats unset Sentry and Langfuse configuration as disabled', () => {
    expect(parseObservabilityEnv({}).sentryDsn).toBeUndefined();
    expect(parseObservabilityEnv({}).langfuse).toBeUndefined();
    expect(parseEnv(production).observability.langfuse).toBeUndefined();
    expect(
      parseWorkerEnv({ DATABASE_URL: production.DATABASE_URL }).observability.sentryDsn,
    ).toBeUndefined();
  });

  test('treats empty telemetry strings as unset', () => {
    const parsed = parseObservabilityEnv({
      SENTRY_DSN: '',
      LANGFUSE_PUBLIC_KEY: '',
      LANGFUSE_SECRET_KEY: '',
      LANGFUSE_BASE_URL: '',
      LANGFUSE_CAPTURE_CONTENT: '',
      SENTRY_TRACES_SAMPLE_RATE: '',
      NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE: '',
    });
    expect(parsed.sentryDsn).toBeUndefined();
    expect(parsed.langfuse).toBeUndefined();
    expect(parsed.sentryTracesSampleRate).toBe(0.1);
    expect(parsed.nextPublicSentryTracesSampleRate).toBe(0.1);
    expect(resolveTracesSampleRate('')).toBe(0.1);
    expect(resolveTracesSampleRate(undefined)).toBe(0.1);
    expect(resolveTracesSampleRate('0')).toBe(0);
    expect(resolveTracesSampleRate('0.25')).toBe(0.25);
    expect(resolveTracesSampleRate('2')).toBe(0.1);
  });

  test('requires a well-formed Sentry DSN and sample rate', () => {
    expect(() => parseObservabilityEnv({ SENTRY_DSN: 'not-a-url' })).toThrow('SENTRY_DSN');
    expect(() =>
      parseObservabilityEnv({ SENTRY_DSN: 'https://public@o1.ingest.sentry.io/1?leak=1' }),
    ).toThrow('SENTRY_DSN');
    expect(() => parseObservabilityEnv({ SENTRY_TRACES_SAMPLE_RATE: '2' })).toThrow(
      'SENTRY_TRACES_SAMPLE_RATE',
    );
    expect(() => parseObservabilityEnv({ NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE: '2' })).toThrow(
      'NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE',
    );
    expect(
      parseObservabilityEnv({
        SENTRY_DSN: 'https://publickey@o1.ingest.sentry.io/123',
        SENTRY_TRACES_SAMPLE_RATE: '0.2',
      }).sentryTracesSampleRate,
    ).toBe(0.2);
  });

  test('requires Langfuse keys as a pair and validates the base URL', () => {
    expect(() => parseObservabilityEnv({ LANGFUSE_PUBLIC_KEY: 'pk-lf-test' })).toThrow(
      'LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY',
    );
    expect(() =>
      parseObservabilityEnv({
        LANGFUSE_PUBLIC_KEY: 'pk-lf-test',
        LANGFUSE_SECRET_KEY: 'sk-lf-test',
        LANGFUSE_BASE_URL: 'http://langfuse.example.com',
      }),
    ).toThrow('LANGFUSE_BASE_URL');
    expect(
      parseObservabilityEnv({
        LANGFUSE_PUBLIC_KEY: 'pk-lf-test',
        LANGFUSE_SECRET_KEY: 'sk-lf-test',
        LANGFUSE_CAPTURE_CONTENT: 'true',
      }).langfuse,
    ).toEqual({
      publicKey: 'pk-lf-test',
      secretKey: 'sk-lf-test',
      baseUrl: 'https://cloud.langfuse.com',
      captureContent: true,
    });
  });
});

describe('redaction', () => {
  test('redacts secrets and refuses untrusted tag values', () => {
    expect(redactString('Bearer sk-or-secret-key and pk-lf-aaaa')).toContain('[redacted]');
    expect(
      redactValue(
        {
          OPENROUTER_API_KEY: 'sk-or-secret',
          nested: {
            authorization: 'Bearer abc',
            prompt: 'PRIVATE_SYSTEM_PROMPT that is long enough to drop',
          },
        },
        { captureContent: false },
      ),
    ).toEqual({
      OPENROUTER_API_KEY: '[redacted]',
      nested: { authorization: '[redacted]', prompt: '[redacted]' },
    });
    expect(
      safeOrbitTags({
        agent_id: agentId,
        session_id: sessionId,
        session_kind: 'mission',
        stage: 'evaluator',
        draft: 'please follow me',
        input: 'untrusted inbound post',
        OPENROUTER_API_KEY: 'sk-or-secret',
      }),
    ).toEqual({
      'orbit.agent_id': agentId,
      'orbit.session_id': sessionId,
      'orbit.session_kind': 'mission',
    });
  });

  test('strips request bodies, cookies and unsafe tags from Sentry events', () => {
    const event = redactSentryEvent({
      message: 'Bearer secret-token failed',
      user: { email: 'admin@example.com' },
      tags: { 'orbit.session_id': sessionId, draft: 'PRIVATE_DRAFT' },
      request: {
        data: { prompt: 'PRIVATE_PROMPT' },
        cookies: { session: 'abc' },
        headers: { authorization: 'Bearer secret', 'content-type': 'application/json' },
      },
      exception: { values: [{ type: 'Error', value: 'sk-or-secret exploded' }] },
    });
    expect(event.user).toBeUndefined();
    expect(event.request?.data).toBeUndefined();
    expect(event.request?.cookies).toBeUndefined();
    expect(event.request?.headers?.authorization).toBeUndefined();
    expect(event.tags as Record<string, unknown>).toEqual({
      'orbit.session_id': sessionId,
    });
    expect(JSON.stringify(event)).not.toMatch(
      /PRIVATE_|sk-or-secret|secret-token|admin@example.com/,
    );
  });

  test('strips SQL bind parameters from Sentry exception chains', () => {
    const params = JSON.stringify({
      mission: 'PRIVATE_MISSION',
      instructions: 'PRIVATE_SYSTEM_PROMPT for the agent',
    });
    const drizzleMessage = `Failed query: insert into "configurations" ("config") values ($1)\nparams: [${params}]`;
    const event = redactSentryEvent({
      message: drizzleMessage,
      extra: {
        params: [
          { mission: 'PRIVATE_MISSION', instructions: 'PRIVATE_SYSTEM_PROMPT for the agent' },
        ],
      },
      exception: {
        values: [
          { type: 'DrizzleQueryError', value: drizzleMessage },
          {
            type: 'Error',
            value: `Failed query: update templates set config = $1\nparams: [${params}]`,
          },
        ],
      },
    });
    expect(JSON.stringify(event)).not.toMatch(/PRIVATE_/);
    expect(event.message).toContain('params: [redacted]');
    expect(event.exception?.values?.[0]?.value).toContain('params: [redacted]');
    expect(event.exception?.values?.[1]?.value).toContain('params: [redacted]');
    expect((event.extra as Record<string, unknown> | undefined)?.params).toBe('[redacted]');
    const sanitized = sanitizeError(new Error(drizzleMessage), 'Orbit web request failed');
    expect(sanitized.message).toBe('Orbit web request failed');
    expect(sanitized.message).not.toMatch(/PRIVATE_/);
  });

  test('strips query strings and provider keys from Sentry events', () => {
    const event = redactSentryEvent({
      message: 'GET https://api.example.com/x?code=PRIVATE_CODE failed for re_AbCdEf1234567890xyz',
      transaction: 'GET /oauth/authorize?state=PRIVATE_STATE',
      request: { url: 'https://orbit.example/oauth/authorize?code=PRIVATE_CODE#PRIVATE' },
      breadcrumbs: [{ data: { url: 'https://orbit.example/s?q=PRIVATE_QUERY' } }],
    });
    expect(event.request?.url).toBe('https://orbit.example/oauth/authorize');
    expect(event.transaction).toBe('GET /oauth/authorize');
    expect(JSON.stringify(event)).not.toMatch(/PRIVATE|re_AbCd/);
    expect(redactString(`x AAAA${'b%2'.repeat(15)} y`)).toBe('x [redacted] y');
    expect(redactString('fc-0123456789abcdef0123456789abcdef')).toBe('[redacted]');
    expect(redactString('core_messages_received_total')).toBe('core_messages_received_total');
  });

  test('scrubs performance spans but keeps what makes them useful', () => {
    const span = redactSentrySpan<{ name: string; attributes: Record<string, unknown> }>({
      name: 'GET https://api.example.com/users?email=PRIVATE',
      attributes: {
        'url.full': 'https://api.example.com/users?email=PRIVATE',
        'url.query': 'email=PRIVATE',
        'http.request.header.cookie': 'PRIVATE',
        'gen_ai.input.messages': 'PRIVATE prompt',
        'gen_ai.usage.input_tokens': 12,
        'user.email': 'PRIVATE',
        'db.query.text': 'select id from agents where id = $1',
        'http.response.status_code': 200,
      },
    });
    expect(span).toEqual({
      name: 'GET https://api.example.com/users',
      attributes: {
        'url.full': 'https://api.example.com/users',
        'gen_ai.usage.input_tokens': 12,
        'db.query.text': 'select id from agents where id = $1',
        'http.response.status_code': 200,
      },
    });
  });

  test('redacts Sentry breadcrumb arrays without throwing', () => {
    const event = redactSentryEvent({
      breadcrumbs: [
        { message: 'Bearer secret-token', data: { prompt: 'PRIVATE_PROMPT is long enough' } },
      ],
    });
    expect(Array.isArray(event.breadcrumbs)).toBe(true);
    const crumbs = event.breadcrumbs as { message?: string; data?: unknown }[];
    expect(crumbs[0]?.message).toContain('[redacted]');
    expect(JSON.stringify(event)).not.toMatch(/secret-token|PRIVATE_PROMPT/);
  });
});

describe('disabled observability', () => {
  test('does not make network calls when exporters are unset', async () => {
    const calls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        calls.push(String(input));
        return originalFetch(input, init);
      },
      originalFetch,
    );
    try {
      let recording: unknown;
      await traceModelCall(session, 'test/model', async (telemetry) => {
        recording = telemetry;
        return { costMicros: 1 };
      });
      expect(recording).toEqual({ isEnabled: false });
      reportFailure('worker.queue', { sessionId, agentId, jobId });
      await flushTelemetry();
      expect(calls).toEqual([]);
      expect(getTestSpans()).toEqual([]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('session spans', () => {
  test('a model call is traced with its session and cost, never with what was written', async () => {
    installTestTelemetry();
    process.env.LANGFUSE_CAPTURE_CONTENT = 'true';
    await traceModelCall(session, 'test/model', async (telemetry) => {
      expect(telemetry).toMatchObject({ recordInputs: false, recordOutputs: false });
      return { inputTokens: 10, outputTokens: 5, costMicros: 2500 };
    });
    await flushTelemetry();
    const spans = getTestSpans();
    const root = spans.find((span) => span.name === 'orbit.session');
    expect(root?.attributes).toMatchObject({
      'langfuse.session.id': sessionId,
      'langfuse.user.id': agentId,
      'langfuse.observation.model.name': 'test/model',
      'orbit.cost_usd': 0.0025,
      'orbit.input_tokens': 10,
      'orbit.output_tokens': 5,
    });
    expect(JSON.stringify(root?.attributes)).toContain('mission');
    expect(JSON.stringify(root?.attributes)).toContain(configurationId);
  });

  test('only tries and evaluations may record what was written, and only when asked', async () => {
    installTestTelemetry();
    process.env.LANGFUSE_PUBLIC_KEY = 'pk-lf-fixture';
    process.env.LANGFUSE_SECRET_KEY = 'sk-lf-fixture';
    const recorded = async (capture: string) => {
      process.env.LANGFUSE_CAPTURE_CONTENT = capture;
      const kinds: string[] = [];
      for (const kind of ['mission', 'admin_chat', 'child', 'playground', 'evaluation'])
        await traceModelCall({ ...session, kind }, 'test/model', async (telemetry) => {
          if (telemetry.recordInputs || telemetry.recordOutputs) kinds.push(kind);
          return {};
        });
      return kinds;
    };
    expect(await recorded('false')).toEqual([]);
    expect(await recorded('true')).toEqual(['playground', 'evaluation']);
    await traceModelCall(
      { ...session, kind: 'evaluation', privateContent: true },
      'test/model',
      async (telemetry) => {
        expect(telemetry).toMatchObject({ recordInputs: false, recordOutputs: false });
        return {};
      },
    );
  });

  test('a failed call is marked, without its error text, and is not made again', async () => {
    installTestTelemetry();
    let calls = 0;
    await expect(
      traceModelCall(session, 'test/model', async () => {
        calls += 1;
        throw new Error('PRIVATE provider failure');
      }),
    ).rejects.toThrow('PRIVATE provider failure');
    expect(calls).toBe(1);
    const [span] = getTestSpans();
    expect(span.attributes['langfuse.observation.level']).toBe('ERROR');
    expect(JSON.stringify([span.attributes, span.status, span.events])).not.toContain('PRIVATE');
  });

  test('maps OpenRouter cost onto Langfuse generation attributes', () => {
    expect(generationCostAttributes(0.0025)).toEqual({
      'gen_ai.usage.cost': 0.0025,
      'langfuse.observation.cost_details': JSON.stringify({ total: 0.0025 }),
    });
    expect(
      openRouterCostUsd({
        providerMetadata: { openrouter: { usage: { cost: 0.0025 } } },
      }),
    ).toBe(0.0025);
    const recorded: Record<string, string | number> = {};
    applyOpenRouterCostToSpan(
      {
        setAttribute(key, value) {
          recorded[key] = value;
        },
      },
      { openrouter: { usage: { cost: 0.0025 } } },
    );
    expect(recorded).toEqual({
      'gen_ai.usage.cost': 0.0025,
      'langfuse.observation.cost_details': JSON.stringify({ total: 0.0025 }),
    });
    expect(langfuseMetadataAttributes({ 'orbit.session_id': sessionId })).toEqual({
      'langfuse.observation.metadata.orbit.session_id': JSON.stringify(sessionId),
    });
  });

  test('installs async context when Langfuse is enabled without Sentry', async () => {
    process.env.LANGFUSE_PUBLIC_KEY = 'pk-lf-test';
    process.env.LANGFUSE_SECRET_KEY = 'sk-lf-test';
    expect(parseObservabilityEnv(process.env).sentryDsn).toBeUndefined();
    expect(
      parseWorkerEnv({
        DATABASE_URL: production.DATABASE_URL,
        LANGFUSE_PUBLIC_KEY: 'pk-lf-test',
        LANGFUSE_SECRET_KEY: 'sk-lf-test',
      }).observability.langfuse,
    ).toBeDefined();
    ensureTelemetryContext();
    const probe = await parentSpanViaActiveContext();
    expect(probe.childParentId).toBe(probe.parentId);
    expect(probe.parentId).toBeDefined();
  });
});
