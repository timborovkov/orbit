import { describe, expect, test } from 'bun:test';

import {
  isStructuredOutputWithToolsError,
  modelSupportsStructuredOutputWithTools,
  structuredDecisionInstructions,
  structuredOutputToolsMiddleware,
  withoutJsonResponseFormat,
} from '@/lib/runtime/structured-output';

describe('modelSupportsStructuredOutputWithTools', () => {
  test('keeps native JSON + tools for capable and unknown models', () => {
    expect(modelSupportsStructuredOutputWithTools('openai/gpt-4o')).toBe(true);
    expect(modelSupportsStructuredOutputWithTools('anthropic/claude-sonnet-4.5')).toBe(true);
    expect(modelSupportsStructuredOutputWithTools('google/gemini-3-flash-preview')).toBe(true);
    expect(modelSupportsStructuredOutputWithTools('google/gemini-3.0-pro')).toBe(true);
    expect(modelSupportsStructuredOutputWithTools('google/gemma-3-27b-it')).toBe(true);
    expect(modelSupportsStructuredOutputWithTools('test/main')).toBe(true);
  });

  test('detects Gemini 2.x and earlier that reject JSON response_format with tools', () => {
    expect(modelSupportsStructuredOutputWithTools('google/gemini-2.5-flash-lite')).toBe(false);
    expect(modelSupportsStructuredOutputWithTools('google/gemini-2.5-flash')).toBe(false);
    expect(modelSupportsStructuredOutputWithTools('google/gemini-2.0-flash')).toBe(false);
    expect(modelSupportsStructuredOutputWithTools('google/gemini-1.5-pro')).toBe(false);
    expect(modelSupportsStructuredOutputWithTools('google/gemini-2.5-flash-lite:free')).toBe(false);
    expect(modelSupportsStructuredOutputWithTools('gemini-flash')).toBe(false);
    expect(modelSupportsStructuredOutputWithTools('google/gemini-exp-1206')).toBe(false);
  });
});

test('isStructuredOutputWithToolsError matches the Google AI Studio provider message', () => {
  expect(
    isStructuredOutputWithToolsError(
      new Error(
        '[Google AI Studio] google/gemini-2.5-flash-lite does not support a JSON response_format combined with tool calling. Remove response_format or tools, or use a Gemini 3 model.',
      ),
    ),
  ).toBe(true);
  expect(isStructuredOutputWithToolsError(new Error('rate limited'))).toBe(false);
  expect(isStructuredOutputWithToolsError('not an error')).toBe(false);
});

test('incompatible models get a JSON-from-text instruction when tools are attached', () => {
  expect(structuredDecisionInstructions('Decide.', 'google/gemini-2.5-flash-lite', true)).toContain(
    'single JSON object',
  );
  expect(structuredDecisionInstructions('Decide.', 'openai/gpt-4o', true)).toBe('Decide.');
  expect(structuredDecisionInstructions('Decide.', 'google/gemini-2.5-flash-lite', false)).toBe(
    'Decide.',
  );
});

test('withoutJsonResponseFormat drops only the JSON response_format field', () => {
  expect(
    withoutJsonResponseFormat({
      tools: [{ name: 'search' }],
      responseFormat: { type: 'json' },
      prompt: 'x',
    }),
  ).toEqual({ tools: [{ name: 'search' }], prompt: 'x' });
});

describe('structuredOutputToolsMiddleware', () => {
  const jsonAndTools = {
    prompt: [],
    tools: [{ type: 'function', name: 'search' }],
    responseFormat: { type: 'json' as const, schema: { type: 'object' as const } },
  };

  test('split mode drops JSON response_format while tools are present', async () => {
    const middleware = structuredOutputToolsMiddleware({ split: true });
    const result = await middleware.transformParams?.({
      type: 'generate',
      params: jsonAndTools as never,
      model: {} as never,
    });
    expect(result).toMatchObject({ tools: jsonAndTools.tools });
    expect(
      result && 'responseFormat' in result ? result.responseFormat : undefined,
    ).toBeUndefined();
  });

  test('capable mode keeps JSON response_format with tools', async () => {
    const middleware = structuredOutputToolsMiddleware({ split: false });
    const result = await middleware.transformParams?.({
      type: 'generate',
      params: jsonAndTools as never,
      model: {} as never,
    });
    expect(result).toMatchObject(jsonAndTools);
  });

  test('split mode keeps JSON response_format once tools are gone', async () => {
    const middleware = structuredOutputToolsMiddleware({ split: true });
    const params = { prompt: [], responseFormat: { type: 'json' as const } };
    const result = await middleware.transformParams?.({
      type: 'generate',
      params: params as never,
      model: {} as never,
    });
    expect(result).toEqual(params);
  });

  test('retries generate without JSON response_format after the provider rejects the pair', async () => {
    const middleware = structuredOutputToolsMiddleware({ split: false });
    const retried: unknown[] = [];
    const result = await middleware.wrapGenerate?.({
      doGenerate: async () => {
        throw new Error(
          '[Google AI Studio] google/gemini-2.5-flash-lite does not support a JSON response_format combined with tool calling.',
        );
      },
      doStream: async () => {
        throw new Error('unused');
      },
      params: jsonAndTools as never,
      model: {
        doGenerate: async (params: unknown) => {
          retried.push(params);
          return { content: [], finishReason: 'stop', usage: {}, warnings: [] };
        },
      } as never,
    });
    expect(retried).toEqual([{ prompt: [], tools: jsonAndTools.tools }]);
    expect(result).toMatchObject({ content: [] });
  });
});
