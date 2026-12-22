import { expect, test } from 'bun:test';

import { BudgetError } from '@/lib/budgets';
import {
  isRetryableInfrastructureError,
  RetryableInfrastructureError,
  retryableStore,
} from '@/lib/runtime/errors';
import type { ResolvedModelProfile } from '@/lib/runtime/model-profiles';
import { costMicrosFromSteps, quoteOpenRouter, reasoningParameter } from '@/lib/runtime/openrouter';

const profile: ResolvedModelProfile = {
  modelId: 'example/main',
  maxOutputTokens: 8000,
  temperature: 0,
};
const signal = AbortSignal.timeout(10_000);
const endpoint = {
  context_length: 16_000,
  max_completion_tokens: 10_000,
  supported_parameters: ['max_tokens', 'tool_choice', 'temperature', 'tools', 'reasoning'],
  tag: 'priced-provider',
  pricing: { prompt: '0.000001', completion: '0.000002', internal_reasoning: '0.000003' },
};
const catalog = (endpoints: unknown[], id?: string) =>
  (async () => Response.json({ data: { id, endpoints } })) as unknown as typeof fetch;

test('every kind of reasoning setting reaches OpenRouter in its own form', () => {
  const sent = (reasoning: ResolvedModelProfile['reasoning']) =>
    reasoningParameter({ ...profile, reasoning });
  expect(sent({ mode: 'effort', effort: 'max' })).toEqual({ effort: 'max' });
  expect(sent({ mode: 'budget', tokens: 2500 })).toEqual({ max_tokens: 2500 });
  expect(sent({ mode: 'toggle', enabled: false })).toEqual({ enabled: false });
  expect(sent(undefined)).toBeUndefined();
});

test('a quote covers only providers that can serve the request, and avoids one that refused', async () => {
  const endpoints = [
    { ...endpoint, tag: 'too-small', max_completion_tokens: 4000 },
    {
      ...endpoint,
      tag: 'ignores-temperature',
      supported_parameters: ['max_tokens', 'tool_choice', 'tools', 'reasoning'],
    },
    { ...endpoint, tag: 'no-tools', supported_parameters: ['max_tokens', 'temperature'] },
    { ...endpoint, tag: 'missing-rate', pricing: { prompt: '0' } },
    endpoint,
    { ...endpoint, tag: 'eligible-alternative' },
  ];
  const reasoned: ResolvedModelProfile = {
    ...profile,
    reasoning: { mode: 'budget', tokens: 2500 },
  };
  const quote = await quoteOpenRouter(reasoned, signal, { requireTools: true }, catalog(endpoints));
  // 16,000 input tokens and 8,000 output tokens, with reasoning billed on top.
  expect(quote).toMatchObject({ endpoint: 'priced-provider', upperBoundMicros: 56_000 });
  const retry = await quoteOpenRouter(
    reasoned,
    signal,
    { requireTools: true, throttledProviders: ['priced-provider'] },
    catalog(endpoints),
  );
  expect(retry?.endpoint).toBe('eligible-alternative');
  const bounded = await quoteOpenRouter(
    reasoned,
    signal,
    { requireTools: true, maxInputTokens: 1000 },
    catalog(endpoints),
  );
  expect(bounded?.upperBoundMicros).toBe(41_000);
});

test('a model without an exact, priced match has no quote', async () => {
  const quote = (modelId: string, fetchImpl: typeof fetch) =>
    quoteOpenRouter({ ...profile, modelId }, signal, {}, fetchImpl);
  expect(await quote('openrouter/auto:free', catalog([], 'openrouter/free'))).toBeUndefined();
  expect(await quote('example/main', catalog([]))).toBeUndefined();
  expect(await quote('example/main:free', catalog([endpoint]))).toBeUndefined();
  expect(await quote('example/main:free', catalog([endpoint], 'example/main'))).toBeUndefined();
  expect(await quote('example/main:free', catalog([endpoint], 'example/main:free'))).toMatchObject({
    endpoint: 'priced-provider',
  });
});

test('the cost stays unknown unless every step reports one', () => {
  const step = (cost?: number) => ({ providerMetadata: { openrouter: { usage: { cost } } } });
  expect(costMicrosFromSteps([step(0.01), step(0.02)])).toBe(30_000);
  expect(costMicrosFromSteps([step(0.01), step()])).toBeUndefined();
  expect(costMicrosFromSteps([step(0.01), { providerMetadata: {} }])).toBeUndefined();
  expect(costMicrosFromSteps([])).toBeUndefined();
});

test('a storage failure can be retried, and a spent budget is not one', async () => {
  const failing = (error: Error) => retryableStore(() => Promise.reject(error));
  const failure = await failing(new Error('connection reset')).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(RetryableInfrastructureError);
  expect(isRetryableInfrastructureError(failure)).toBe(true);
  await expect(failing(new BudgetError('daily-requests'))).rejects.toBeInstanceOf(BudgetError);
});
