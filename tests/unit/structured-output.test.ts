import { describe, expect, test } from 'bun:test';

import {
  isGrammarTooLargeError,
  isStructuredOutputWithToolsError,
  modelSupportsStructuredOutputWithTools,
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

test('withoutJsonResponseFormat drops the field and moves the schema into the system prompt', () => {
  const schema = { type: 'object', required: ['action'] };
  const stripped = withoutJsonResponseFormat({
    tools: [{ name: 'search' }],
    responseFormat: { type: 'json', schema },
    prompt: [
      { role: 'system', content: 'Decide.' },
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ],
  });
  expect(stripped).not.toHaveProperty('responseFormat');
  expect(stripped.tools).toEqual([{ name: 'search' }]);
  const [system, user] = stripped.prompt;
  expect(system.content).toStartWith('Decide.');
  expect(system.content).toContain(JSON.stringify(schema));
  expect(user).toEqual({ role: 'user', content: [{ type: 'text', text: 'hi' }] });
});

test('withoutJsonResponseFormat adds a system message when the prompt has none', () => {
  const stripped = withoutJsonResponseFormat({
    responseFormat: { type: 'json', schema: { type: 'object' } },
    prompt: [{ role: 'user', content: 'hi' }],
  });
  expect(stripped.prompt[0]).toMatchObject({ role: 'system' });
  expect(stripped.prompt).toHaveLength(2);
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
    expect(retried).toHaveLength(1);
    expect(retried[0]).not.toHaveProperty('responseFormat');
    expect(retried[0]).toMatchObject({ tools: jsonAndTools.tools });
    expect(JSON.stringify(retried[0])).toContain('JSON Schema');
    expect(result).toMatchObject({ content: [] });
  });
  test('a grammar too large for schema and tools is retried with the schema in text, and later tool steps split', async () => {
    // The shape of the SDK's APICallError for an OpenRouter 400.
    const grammarError = Object.assign(new Error('Provider returned error'), {
      statusCode: 400,
      responseBody:
        '{"error":{"message":"Provider returned error","code":400,"metadata":{"raw":"{\\"type\\":\\"error\\",\\"error\\":{\\"type\\":\\"invalid_request_error\\",\\"message\\":\\"The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools.\\"}}"}}}',
    });
    expect(isGrammarTooLargeError(grammarError)).toBe(true);
    expect(isGrammarTooLargeError(new Error('rate limit'))).toBe(false);
    const middleware = structuredOutputToolsMiddleware({ split: false });
    const retried: unknown[] = [];
    await middleware.wrapStream?.({
      doStream: async () => {
        throw grammarError;
      },
      doGenerate: async () => {
        throw new Error('unused');
      },
      params: jsonAndTools as never,
      model: {
        doStream: async (params: unknown) => {
          retried.push(params);
          return { stream: new ReadableStream() };
        },
      } as never,
    });
    expect(retried).toHaveLength(1);
    expect(retried[0]).not.toHaveProperty('responseFormat');
    expect(JSON.stringify(retried[0])).toContain('JSON Schema');
    // The next tool step does not send the rejected pair again.
    const next = await middleware.transformParams?.({
      type: 'stream',
      params: jsonAndTools as never,
      model: {} as never,
    });
    expect(next && 'responseFormat' in next ? next.responseFormat : undefined).toBeUndefined();
    // The final step without tools keeps native JSON output.
    const last = await middleware.transformParams?.({
      type: 'stream',
      params: { prompt: [], responseFormat: { type: 'json' } } as never,
      model: {} as never,
    });
    expect(last).toMatchObject({ responseFormat: { type: 'json' } });
  });
});
