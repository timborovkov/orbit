import { context, ROOT_CONTEXT, SpanStatusCode, trace, type Tracer } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  type ReadableSpan,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import type { TelemetryOptions } from 'ai';

import {
  type ObservabilityEnv,
  observabilityEnvironment,
  parseObservabilityEnv,
} from '@/lib/observability/env';
import {
  applyOpenRouterCostToSpan,
  langfuseMetadataAttributes,
} from '@/lib/observability/langfuse-attributes';
import { redactValue, safeOrbitTags } from '@/lib/observability/redact';

interface LangfuseHandle {
  processor: { forceFlush(): Promise<void>; shutdown(): Promise<void> };
  client: {
    flush(): Promise<void>;
    shutdown(): Promise<void>;
  };
}

let testExporter: InMemorySpanExporter | undefined;
let testProvider: BasicTracerProvider | undefined;
let langfuse: LangfuseHandle | undefined;
let langfuseInitAttempted = false;
let telemetryContextReady = false;

/** Install async context so Langfuse works without Sentry. Idempotent if Sentry already registered. */
export function ensureTelemetryContext() {
  if (telemetryContextReady) return;
  if (!testProvider && !observability().langfuse) return;
  try {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  } catch (error) {
    swallow('OpenTelemetry context manager setup failed', error);
  }
  telemetryContextReady = true;
}

function observability(): ObservabilityEnv {
  return parseObservabilityEnv(process.env);
}

function swallow(label: string, _error?: unknown) {
  console.warn(label);
}

function isLangfuseEnabled() {
  return testExporter !== undefined || observability().langfuse !== undefined;
}

async function ensureLangfuse() {
  if (testProvider) return;
  if (langfuseInitAttempted) return;
  langfuseInitAttempted = true;
  const config = observability().langfuse;
  if (!config) return;
  ensureTelemetryContext();
  try {
    const [{ LangfuseSpanProcessor }, { setLangfuseTracerProvider }, { LangfuseClient }] =
      await Promise.all([
        import('@langfuse/otel'),
        import('@langfuse/tracing'),
        import('@langfuse/client'),
      ]);
    const processor = new LangfuseSpanProcessor({
      publicKey: config.publicKey,
      secretKey: config.secretKey,
      baseUrl: config.baseUrl,
      environment: observabilityEnvironment(),
      mediaUploadEnabled: false,
      timeout: 3,
      exportMode: 'batched',
      mask: ({ data }: { data: unknown }) =>
        redactValue(data, { captureContent: config.captureContent }),
      shouldExportSpan: () => true,
    });
    const provider = new BasicTracerProvider({ spanProcessors: [processor] });
    setLangfuseTracerProvider(provider);
    const client = new LangfuseClient({
      publicKey: config.publicKey,
      secretKey: config.secretKey,
      baseUrl: config.baseUrl,
      timeout: 3,
    });
    langfuse = { processor, client };
  } catch (error) {
    swallow('Langfuse exporter setup failed', error);
    langfuse = undefined;
  }
}

async function getTracer(): Promise<Tracer | undefined> {
  if (testProvider) return testProvider.getTracer('orbit');
  await ensureLangfuse();
  if (!isLangfuseEnabled()) return;
  try {
    const { getLangfuseTracer } = await import('@langfuse/tracing');
    return getLangfuseTracer();
  } catch (error) {
    swallow('Langfuse tracer is unavailable', error);
  }
}

export function installTestTelemetry() {
  testExporter = new InMemorySpanExporter();
  testProvider = new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(testExporter)],
  });
  ensureTelemetryContext();
  return testExporter;
}

/** Verify `context.with` parents child spans when Sentry is not initialized. */
export async function parentSpanViaActiveContext() {
  ensureTelemetryContext();
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(exporter)],
  });
  try {
    const tracer = provider.getTracer('orbit');
    const parent = tracer.startSpan('orbit.context.parent', {}, ROOT_CONTEXT);
    context.with(trace.setSpan(ROOT_CONTEXT, parent), () => {
      tracer.startSpan('orbit.context.child', {}, context.active()).end();
    });
    parent.end();
    await provider.forceFlush();
    const spans = exporter.getFinishedSpans();
    const parentSpan = spans.find((span) => span.name === 'orbit.context.parent');
    const childSpan = spans.find((span) => span.name === 'orbit.context.child');
    return {
      parentId: parentSpan?.spanContext().spanId,
      childParentId: childSpan?.parentSpanContext?.spanId,
    };
  } finally {
    await provider.shutdown();
  }
}

export function getTestSpans(): ReadableSpan[] {
  return testExporter?.getFinishedSpans() ?? [];
}

export async function resetTestTelemetry() {
  try {
    await testProvider?.forceFlush();
  } catch (error) {
    swallow('Test tracer flush failed', error);
  }
  try {
    await testProvider?.shutdown();
  } catch {
    // Provider shutdown is best-effort in tests.
  }
  testExporter?.reset();
  testExporter = undefined;
  testProvider = undefined;
  langfuse = undefined;
  langfuseInitAttempted = false;
  try {
    const { setLangfuseTracerProvider } = await import('@langfuse/tracing');
    setLangfuseTracerProvider(null);
  } catch {
    // Tracing package may be unused on the disabled path.
  }
}

async function aiSdkTelemetry(kind: string, privateContent = false): Promise<TelemetryOptions> {
  // Real work, private chats and what they delegate hold private correspondence.
  const content =
    !privateContent &&
    ['playground', 'evaluation'].includes(kind) &&
    observability().langfuse?.captureContent === true;
  const options = {
    isEnabled: true,
    recordInputs: content,
    recordOutputs: content,
    functionId: `orbit.${kind}`,
  };
  try {
    const { LangfuseVercelAiSdkIntegration } = await import('@langfuse/vercel-ai-sdk');
    const tracer = await getTracer();
    const integration = new LangfuseVercelAiSdkIntegration(tracer ? { tracer } : undefined);
    const executeLanguageModelCall = integration.executeLanguageModelCall.bind(integration);
    integration.executeLanguageModelCall = ({ callId, execute }) =>
      executeLanguageModelCall({
        callId,
        execute: async () => {
          const result = await execute();
          applyOpenRouterCostToSpan(trace.getActiveSpan(), result);
          return result;
        },
      });
    return { ...options, integrations: [integration] };
  } catch (error) {
    swallow('Langfuse AI SDK integration failed', error);
    return options;
  }
}

/**
 * Trace one model call of an agent's session. Langfuse groups the calls of a session. Tracing never
 * affects the call.
 */
export async function traceModelCall<
  T extends { inputTokens?: number; outputTokens?: number; costMicros?: number },
>(
  session: {
    agentId: string;
    id: string;
    kind: string;
    configurationId: string;
    /** It holds somebody's private message, which is never recorded. */
    privateContent?: boolean;
  },
  modelId: string,
  call: (telemetry: TelemetryOptions) => Promise<T>,
): Promise<T> {
  const tracer = await getTracer();
  if (!tracer) return await call({ isEnabled: false });
  const tags = safeOrbitTags({
    agent_id: session.agentId,
    session_id: session.id,
    session_kind: session.kind,
    configuration_id: session.configurationId,
    environment: observabilityEnvironment(),
  });
  const span = tracer.startSpan(
    'orbit.session',
    {
      attributes: {
        ...tags,
        ...langfuseMetadataAttributes(tags, 'both'),
        'langfuse.observation.type': 'agent',
        'langfuse.trace.name': 'orbit.session',
        'langfuse.session.id': session.id,
        'langfuse.user.id': session.agentId,
        'langfuse.environment': observabilityEnvironment(),
        ...(/^[\w.-]+\/[\w.:-]+$/.test(modelId)
          ? { 'langfuse.observation.model.name': modelId }
          : {}),
      },
    },
    ROOT_CONTEXT,
  );
  const start = performance.now();
  try {
    const telemetry = await aiSdkTelemetry(session.kind, session.privateContent);
    const result = await context.with(trace.setSpan(ROOT_CONTEXT, span), () => call(telemetry));
    const usage = {
      'orbit.duration_ms': Math.round(performance.now() - start),
      'orbit.input_tokens': result.inputTokens ?? 0,
      'orbit.output_tokens': result.outputTokens ?? 0,
      ...(result.costMicros !== undefined && {
        'orbit.cost_usd': result.costMicros / 1_000_000,
      }),
    };
    span.setAttributes({ ...usage, ...langfuseMetadataAttributes(usage) });
    return result;
  } catch (error) {
    span.setAttribute('langfuse.observation.level', 'ERROR');
    span.setStatus({ code: SpanStatusCode.ERROR, message: 'Inference failed' });
    throw error;
  } finally {
    span.end();
  }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Record an approval decision as a short-lived Langfuse/OTel span when configured.
 * Never includes drafts, payloads, or actor emails. Best-effort and non-blocking.
 */
export function recordApprovalDecision(input: {
  intentId: string;
  agentId: string;
  sessionId?: string | null;
  decision: 'approved' | 'rejected';
}) {
  if (!uuid.test(input.intentId) || !uuid.test(input.agentId)) return;
  void (async () => {
    try {
      const tracer = await getTracer();
      if (!tracer) return;
      const tags = safeOrbitTags({
        'orbit.approval.decision': input.decision,
        'orbit.intent_id': input.intentId,
        'orbit.agent_id': input.agentId,
        ...(input.sessionId && uuid.test(input.sessionId)
          ? { 'orbit.session_id': input.sessionId }
          : {}),
      });
      const span = tracer.startSpan(
        'orbit.approval.decision',
        {
          attributes: {
            ...tags,
            ...langfuseMetadataAttributes(tags),
            'langfuse.observation.type': 'event',
          },
        },
        ROOT_CONTEXT,
      );
      span.end();
    } catch (error) {
      swallow('Langfuse approval decision span failed', error);
    }
  })();
}

export async function flushTelemetry() {
  try {
    await testProvider?.forceFlush();
  } catch (error) {
    swallow('Test tracer flush failed', error);
  }
  if (!langfuse) return;
  try {
    await Promise.all([langfuse.processor.forceFlush(), langfuse.client.flush()]);
  } catch (error) {
    swallow('Observability flush failed', error);
  }
}

export async function shutdownTelemetry() {
  await flushTelemetry();
  try {
    await langfuse?.processor.shutdown();
    await langfuse?.client.shutdown();
  } catch (error) {
    swallow('Observability shutdown failed', error);
  }
  langfuse = undefined;
  langfuseInitAttempted = false;
}
