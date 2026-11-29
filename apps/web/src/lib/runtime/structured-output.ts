import { extractJsonMiddleware, type LanguageModelMiddleware, wrapLanguageModel } from 'ai';

type ResponseFormatParams = {
  tools?: unknown;
  responseFormat?: { type?: string } | null;
};

const JSON_DECISION_INSTRUCTION =
  ' After any tool use, reply with a single JSON object for the decision. Do not wrap it in markdown.';

/**
 * Gemini 2.x and earlier (Google AI Studio) reject JSON response_format when tools
 * are present. Gemini 3+ accepts both. Other providers keep native structured output
 * with tools.
 */
export function modelSupportsStructuredOutputWithTools(model: string): boolean {
  const id = model.trim().toLowerCase();
  const versioned = id.match(/(?:^|\/)gemini-(\d+)(?:\.\d+)?(?:[-:]|$)/);
  if (versioned) return Number(versioned[1]) >= 3;
  return !/(?:^|\/)gemini-(?:flash|pro|ultra|exp)(?:[-:]|$)/.test(id);
}

export function isStructuredOutputWithToolsError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : '';
  return /response_format combined with tool/i.test(message);
}

export function structuredDecisionInstructions(
  system: string,
  model: string,
  hasTools: boolean,
): string {
  if (hasTools && !modelSupportsStructuredOutputWithTools(model)) {
    return `${system}${JSON_DECISION_INSTRUCTION}`;
  }
  return system;
}

export function withoutJsonResponseFormat<T extends { responseFormat?: unknown }>(
  params: T,
): Omit<T, 'responseFormat'> {
  const rest = { ...params };
  delete rest.responseFormat;
  return rest;
}

function hasToolDefinitions(tools: unknown): boolean {
  return Array.isArray(tools) && tools.length > 0;
}

function hasJsonResponseFormat(params: ResponseFormatParams): boolean {
  return params.responseFormat?.type === 'json';
}

function shouldRetryWithoutJson(error: unknown, params: ResponseFormatParams): boolean {
  return (
    isStructuredOutputWithToolsError(error) &&
    hasToolDefinitions(params.tools) &&
    hasJsonResponseFormat(params)
  );
}

/** Strip JSON response_format on tool-bearing steps; retry once if the provider still rejects the pair. */
export function structuredOutputToolsMiddleware(options: {
  split: boolean;
}): LanguageModelMiddleware {
  return {
    specificationVersion: 'v4',
    transformParams: ({ params }) =>
      Promise.resolve(
        options.split && hasToolDefinitions(params.tools) && hasJsonResponseFormat(params)
          ? withoutJsonResponseFormat(params)
          : params,
      ),
    wrapGenerate: async ({ doGenerate, params, model }) => {
      try {
        return await doGenerate();
      } catch (error) {
        if (!shouldRetryWithoutJson(error, params)) throw error;
        return await model.doGenerate(withoutJsonResponseFormat(params));
      }
    },
    wrapStream: async ({ doStream, params, model }) => {
      try {
        return await doStream();
      } catch (error) {
        if (!shouldRetryWithoutJson(error, params)) throw error;
        return await model.doStream(withoutJsonResponseFormat(params));
      }
    },
  };
}

export function withStructuredOutputToolCompatibility(
  model: Parameters<typeof wrapLanguageModel>[0]['model'],
  options: { split: boolean },
) {
  return wrapLanguageModel({
    model,
    middleware: options.split
      ? [structuredOutputToolsMiddleware(options), extractJsonMiddleware()]
      : structuredOutputToolsMiddleware(options),
  });
}

export const structuredOutputWithToolsErrorMessage =
  'This model cannot combine structured JSON output with tool calling.';
