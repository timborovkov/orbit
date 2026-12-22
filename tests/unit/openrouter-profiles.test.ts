import { expect, test } from 'bun:test';

import { z } from 'zod';

import { ProviderInferenceError } from '@/lib/runtime/errors';
import { reasoningEfforts, type ResolvedModelProfile } from '@/lib/runtime/model-profiles';
import { openRouterInference, RejectedInference, settleRejection } from '@/lib/runtime/openrouter';
import { simulationDecisionSchema } from '@/lib/runtime/simulation';

const profile = { modelId: 'example/main', maxOutputTokens: 8000, temperature: 0 } as const;
const baseRequest = {
  model: profile.modelId,
  input: 'Fixture input',
  timeZone: 'Europe/Kyiv',
  system: 'Fixture instructions',
  signal: AbortSignal.timeout(10_000),
};

function completion(toolCall = false, content?: string, cost = 0) {
  const decision = { relevant: false, priority: 0, reason: 'Fixture', actions: [] };
  return Response.json({
    id: 'test-completion',
    model: profile.modelId,
    choices: [
      {
        index: 0,
        finish_reason: toolCall ? 'tool_calls' : 'stop',
        message: toolCall
          ? {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'test-tool',
                  type: 'function',
                  function: { name: 'lookup', arguments: JSON.stringify(decision) },
                },
              ],
            }
          : { role: 'assistant', content: content ?? JSON.stringify(decision) },
      },
    ],
    usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60, cost },
  });
}

const prices = { prompt: '0.000001', completion: '0.000002', internal_reasoning: '0.000003' };
const endpoint = {
  context_length: 16_000,
  max_completion_tokens: 10_000,
  supported_parameters: ['max_tokens', 'structured_outputs', 'temperature', 'tools', 'reasoning'],
  tag: 'priced-provider',
  pricing: prices,
};

test('OpenRouter forwards all effort values and zero even without a spend cap', async () => {
  const bodies: Record<string, unknown>[] = [];
  const call = openRouterInference('test-key', (async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return completion();
  }) as typeof fetch);
  for (const effort of reasoningEfforts) {
    await call({ ...baseRequest, profile: { ...profile, reasoning: { mode: 'effort', effort } } });
  }
  for (const [index, effort] of reasoningEfforts.entries()) {
    expect(bodies[index]).toMatchObject({
      messages: expect.arrayContaining([
        expect.objectContaining({
          role: 'system',
          content: [
            {
              type: 'text',
              text: expect.stringMatching(
                /Current date and time in Europe\/Kyiv: .+\nFixture instructions/,
              ),
            },
          ],
        }),
      ]),
      max_tokens: 8000,
      temperature: 0,
      reasoning: { effort },
      provider: { require_parameters: true },
    });
  }
  await call(baseRequest);
  expect(bodies.at(-1)).toMatchObject({ max_tokens: 3000 });
  for (const key of [
    'reasoning',
    'temperature',
    'top_p',
    'top_k',
    'frequency_penalty',
    'presence_penalty',
  ]) {
    expect(bodies.at(-1)).not.toHaveProperty(key);
  }
});

test('OpenRouter forwards toggle-only reasoning and the advanced sampling fields', async () => {
  const bodies: Record<string, unknown>[] = [];
  const call = openRouterInference('test-key', (async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return completion();
  }) as typeof fetch);
  await call({
    ...baseRequest,
    profile: {
      ...profile,
      reasoning: { mode: 'toggle', enabled: false },
      topP: 0.4,
      topK: 4,
      frequencyPenalty: 0,
      presencePenalty: -1,
    },
  });
  expect(bodies[0]).toMatchObject({
    reasoning: { enabled: false },
    top_p: 0.4,
    top_k: 4,
    frequency_penalty: 0,
    presence_penalty: -1,
  });
});

test('quote filters unsupported endpoints and the same cap is sent in every tool round', async () => {
  const bodies: Record<string, unknown>[] = [];
  const call = openRouterInference('test-key', (async (input, init) => {
    if (String(input).endsWith('/endpoints')) {
      return Response.json({
        data: {
          endpoints: [
            { ...endpoint, tag: 'too-small', max_completion_tokens: 4000 },
            {
              ...endpoint,
              tag: 'ignores-temperature',
              supported_parameters: ['max_tokens', 'structured_outputs', 'tools', 'reasoning'],
            },
            endpoint,
            { ...endpoint, tag: endpoint.tag + '/us' },
            { ...endpoint, tag: 'eligible-alternative' },
          ],
        },
      });
    }
    bodies.push(JSON.parse(String(init?.body)));
    return completion(bodies.length === 1);
  }) as typeof fetch);
  const resolved: ResolvedModelProfile = {
    ...profile,
    reasoning: { mode: 'budget', tokens: 2500 },
  };
  const quote = await call.quote?.(baseRequest.model, baseRequest.signal, {
    requireTools: true,
    profile: resolved,
  });
  expect(quote).toMatchObject({ endpoint: endpoint.tag, upperBoundMicros: 56_000 });
  const retry = await call.quote?.(baseRequest.model, baseRequest.signal, {
    requireTools: true,
    profile: resolved,
    throttledProviders: [endpoint.tag.toLowerCase()],
  });
  expect(retry?.endpoint).toBe('eligible-alternative');
  const calls: number[] = [];
  const result = await call({
    ...baseRequest,
    profile: resolved,
    quote,
    tools: {
      lookup: { inputSchema: simulationDecisionSchema({}), execute: async () => 'Fixture result' },
    },
    maxToolSteps: 1,
    beforeProviderCall: async (round) => {
      calls.push(round);
    },
  });
  expect(result.providerCalls).toBe(2);
  expect(calls).toEqual([0, 1]);
  for (const body of bodies) {
    expect(body).toMatchObject({
      max_tokens: 8000,
      reasoning: { max_tokens: 2500 },
      provider: { only: [endpoint.tag], allow_fallbacks: false, require_parameters: true },
    });
  }
});

test('a named model variant can be quoted only when OpenRouter reports that exact ID', async () => {
  const variant = 'example/main:free';
  const call = openRouterInference('test-key', (async (input) => {
    expect(String(input)).toBe(`https://openrouter.ai/api/v1/models/${variant}/endpoints`);
    return Response.json({ data: { id: variant, endpoints: [endpoint] } });
  }) as typeof fetch);
  expect(await call.quote?.(variant, baseRequest.signal)).toMatchObject({ endpoint: endpoint.tag });
});

test('vision posts send the attached image only when the quoted model supports image input', async () => {
  const image = 'https://pbs.twimg.com/media/fixture.png';
  let imageInput = true;
  const messages: unknown[] = [];
  const call = openRouterInference('fixture', (async (input, init) => {
    if (String(input).endsWith('/endpoints'))
      return Response.json({
        data: {
          architecture: { input_modalities: imageInput ? ['text', 'image'] : ['text'] },
          endpoints: [{ ...endpoint, pricing: { ...prices, image: '0.001' } }],
        },
      });
    messages.push(JSON.parse(String(init?.body)).messages);
    return completion();
  }) as typeof fetch);
  for (const supported of [true, false]) {
    imageInput = supported;
    const quote = await call.quote?.(profile.modelId, baseRequest.signal, {
      imageCount: 1,
      profile,
    });
    expect(quote?.supportsImages).toBe(supported);
    await call({ ...baseRequest, profile, quote, images: [image] });
  }
  expect(JSON.stringify(messages[0])).toContain(image);
  expect(JSON.stringify(messages[1])).not.toContain(image);
});

test('evaluator requests JSON healing and rejects an unrepaired decision without exposing it', async () => {
  const bodies: Record<string, unknown>[] = [];
  const call = openRouterInference('test-key', (async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return completion(false, '{"relevant":true,"reason":"private fixture');
  }) as typeof fetch);
  const error = await call({ ...baseRequest, stage: 'evaluator' }).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe('The evaluator returned an invalid structured decision.');
  expect((error as Error).cause).toBe('Invalid model output');
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({
    plugins: [{ id: 'response-healing' }],
    response_format: { type: 'json_schema' },
  });
});

test('a rejected generation releases unused tool rounds and retains earlier paid usage', async () => {
  for (const previousRounds of [0, 1]) {
    let requests = 0;
    const call = openRouterInference('fixture', (async (_input: RequestInfo | URL) => {
      if (requests++ < previousRounds) return completion(true, undefined, 0.003);
      return Response.json({ error: { message: 'rate limit', code: 429 } }, { status: 429 });
    }) as typeof fetch);
    const settlements: number[][] = [];
    await expect(
      call({
        ...baseRequest,
        signal: AbortSignal.timeout(5000),
        tools: {
          lookup: { inputSchema: simulationDecisionSchema({}), execute: async () => 'result' },
        },
        maxToolSteps: 10,
      }).catch((error) =>
        settleRejection(error, async (micros, calls) => {
          settlements.push([micros, calls]);
        }),
      ),
    ).rejects.toThrow('rate limit');
    expect(settlements).toEqual([[previousRounds * 3000, previousRounds]]);
  }
});

const adminRequest = {
  ...baseRequest,
  stage: 'main',
  adminChat: true,
  onAnswerPreview: async () => {},
} as const;
const refusal = {
  choices: [],
  error: { code: 400, message: 'Upstream error from Example: private provider text' },
};
const sse = (...chunks: object[]) =>
  new Response(
    chunks
      .map(
        (chunk) =>
          `data: ${JSON.stringify({ id: 'stream', model: profile.modelId, ...chunk })}\n\n`,
      )
      .join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );

test('a provider refusing a streamed answer is unbilled and reported without its text', async () => {
  const call = openRouterInference('fixture', (async (_input: RequestInfo | URL) =>
    sse(refusal)) as typeof fetch);
  const settlements: number[][] = [];
  const error = await call(adminRequest)
    .catch((cause) =>
      settleRejection(cause, async (micros, calls) => {
        settlements.push([micros, calls]);
      }),
    )
    .catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(RejectedInference);
  expect((error as Error).message).toBe('OpenRouter main: request rejected (HTTP 400).');
  expect(settlements).toEqual([[0, 0]]);
});

test('a stream that fails after producing output keeps its reservation', async () => {
  const partial = {
    choices: [{ index: 0, delta: { role: 'assistant', content: '{"answer":"Hal' } }],
  };
  const call = openRouterInference('fixture', (async (_input: RequestInfo | URL) =>
    sse(partial, refusal)) as typeof fetch);
  const error = await call(adminRequest).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(ProviderInferenceError);
  expect(error).not.toBeInstanceOf(RejectedInference);
  expect((error as Error).message).toBe('OpenRouter main: request rejected (HTTP 400).');
});

test('the admin chat schema never pairs a pattern with length bounds, which Relace rejects', async () => {
  let body = '';
  const call = openRouterInference('fixture', (async (_input: RequestInfo | URL, init) => {
    body = String(init?.body);
    return sse(refusal);
  }) as typeof fetch);
  await call(adminRequest).catch(() => undefined);
  let patterns = 0;
  JSON.parse(body, (_key, value) => {
    if (typeof value?.pattern === 'string') {
      patterns++;
      expect(value).not.toHaveProperty('minLength');
      expect(value).not.toHaveProperty('maxLength');
    }
    return value;
  });
  expect(patterns).toBeGreaterThan(0);
});

test('a refusal after a streamed tool round bills only that round', async () => {
  const toolRound = {
    choices: [
      {
        index: 0,
        delta: {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'tool',
              type: 'function',
              function: { name: 'lookup', arguments: '{}' },
            },
          ],
        },
        finish_reason: 'tool_calls',
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2, cost: 0.003 },
  };
  let requests = 0;
  const call = openRouterInference('fixture', (async (_input: RequestInfo | URL) =>
    sse(requests++ ? refusal : toolRound)) as typeof fetch);
  const settlements: number[][] = [];
  await expect(
    call({
      ...adminRequest,
      tools: { lookup: { inputSchema: z.object({}), execute: async () => 'result' } },
      maxToolSteps: 3,
    }).catch((cause) =>
      settleRejection(cause, async (micros, calls) => {
        settlements.push([micros, calls]);
      }),
    ),
  ).rejects.toThrow('request rejected (HTTP 400)');
  expect(settlements).toEqual([[3000, 1]]);
});
