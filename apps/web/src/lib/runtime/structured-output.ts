import { extractJsonMiddleware, type LanguageModelMiddleware, wrapLanguageModel } from 'ai';

type ResponseFormatParams = {
  tools?: unknown;
  responseFormat?: { type?: string } | null;
};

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

/**
 * Anthropic compiles the JSON schema and every tool schema into one grammar, and refuses the
 * request when that grammar is too large. Each part alone may be accepted: admin chat's schema
 * passes on its own and with no tools, but not with a single browser tool beside it.
 */
export function isGrammarTooLargeError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  // OpenRouter's message is generic; the provider's own reason is in the response body.
  const body = (error as { responseBody?: unknown }).responseBody;
  const text = `${error.message} ${typeof body === 'string' ? body : ''}`;
  return /compiled grammar is too large/i.test(text);
}

type PromptParams = {
  prompt?: unknown;
  responseFormat?: { type?: string; schema?: unknown } | null;
};

function jsonSchemaInstruction(schema: unknown): string {
  const shape = schema ? ` It must match this JSON Schema:\n${JSON.stringify(schema)}` : '';
  return `After any tool use, reply with a single JSON object for the decision. Do not wrap it in markdown.${shape}`;
}

// Stripping response_format also removes the schema from the request, so the
// model must be given it in text or it never learns the required shape.
export function withoutJsonResponseFormat<T extends PromptParams>(
  params: T,
): Omit<T, 'responseFormat'> {
  const { responseFormat, ...rest } = params;
  if (responseFormat?.type !== 'json' || !Array.isArray(params.prompt)) return rest;
  const instruction = jsonSchemaInstruction(responseFormat.schema);
  const prompt = params.prompt as { role?: string; content?: unknown }[];
  const systemIndex = prompt.findIndex((message) => message.role === 'system');
  const system = prompt[systemIndex];
  const systemText = typeof system?.content === 'string' ? system.content : undefined;
  return {
    ...rest,
    prompt:
      system && systemText !== undefined
        ? prompt.map((message, index) =>
            index === systemIndex
              ? { ...system, content: `${systemText}\n\n${instruction}` }
              : message,
          )
        : [{ role: 'system', content: instruction }, ...prompt],
  };
}

function hasToolDefinitions(tools: unknown): boolean {
  return Array.isArray(tools) && tools.length > 0;
}

function hasJsonResponseFormat(params: ResponseFormatParams): boolean {
  return params.responseFormat?.type === 'json';
}

function shouldRetryWithoutJson(error: unknown, params: ResponseFormatParams): boolean {
  return (
    (isStructuredOutputWithToolsError(error) || isGrammarTooLargeError(error)) &&
    hasToolDefinitions(params.tools) &&
    hasJsonResponseFormat(params)
  );
}

/**
 * Strip JSON response_format on tool-bearing steps; retry once if the provider still rejects the
 * pair. After a rejection, the later tool steps of the same call are split from the start.
 */
export function structuredOutputToolsMiddleware(options: {
  split: boolean;
}): LanguageModelMiddleware {
  let split = options.split;
  return {
    specificationVersion: 'v4',
    transformParams: ({ params }) =>
      Promise.resolve(
        split && hasToolDefinitions(params.tools) && hasJsonResponseFormat(params)
          ? withoutJsonResponseFormat(params)
          : params,
      ),
    wrapGenerate: async ({ doGenerate, params, model }) => {
      try {
        return await doGenerate();
      } catch (error) {
        if (!shouldRetryWithoutJson(error, params)) throw error;
        split = true;
        return await model.doGenerate(withoutJsonResponseFormat(params));
      }
    },
    wrapStream: async ({ doStream, params, model }) => {
      try {
        return await doStream();
      } catch (error) {
        if (!shouldRetryWithoutJson(error, params)) throw error;
        split = true;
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
    // Any tool step can fall back to JSON in text, which may arrive in a markdown fence.
    middleware: [structuredOutputToolsMiddleware(options), extractJsonMiddleware()],
  });
}

export const structuredOutputWithToolsErrorMessage =
  'This model cannot combine structured JSON output with tool calling.';
