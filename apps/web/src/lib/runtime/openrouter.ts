import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import {
  APICallError,
  generateText,
  isStepCount,
  NoObjectGeneratedError,
  Output,
  StreamProviderError,
  streamText,
  tool,
  type ToolSet,
} from 'ai';
import { z } from 'zod';

import { agentClock } from '@/lib/runtime/agent-clock';
import { ProviderInferenceError } from '@/lib/runtime/errors';
import {
  defaultOutputTokens,
  type ResolvedModelProfile,
  samplingFields,
  samplingKeys,
} from '@/lib/runtime/model-profiles';
import { upstreamProvider } from '@/lib/runtime/openrouter-routing';
import {
  type InferenceQuote,
  type ModelCall,
  type relationshipDecisionSchema,
  simulationDecisionSchema,
} from '@/lib/runtime/simulation';
import {
  isStructuredOutputWithToolsError,
  modelSupportsStructuredOutputWithTools,
  structuredOutputWithToolsErrorMessage,
  withStructuredOutputToolCompatibility,
} from '@/lib/runtime/structured-output';

const microsPerDollar = 1_000_000;
const rate = z
  .string()
  .regex(/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i)
  .transform(Number)
  .pipe(z.number().min(0).max(1));
const priceFields = z.object({
  prompt: rate,
  completion: rate,
  request: rate.optional(),
  image: rate.optional(),
  input_cache_read: rate.optional(),
  input_cache_write: rate.optional(),
  input_cache_write_1h: rate.optional(),
  internal_reasoning: rate.optional(),
});
const endpoint = z.object({
  tag: z.string().regex(/^[\w/-]+$/),
  context_length: z.number().int().positive().max(10_000_000),
  max_completion_tokens: z.number().int().positive().nullish(),
  supported_parameters: z.array(z.string()),
  pricing: priceFields.extend({ overrides: z.array(priceFields.partial()).optional() }),
});
const modelEndpoints = z.object({
  data: z.object({
    id: z.string().optional(),
    architecture: z.object({ input_modalities: z.array(z.string()).optional() }).optional(),
    endpoints: z.array(z.unknown()),
  }),
});

function explicitParameters(profile: ResolvedModelProfile) {
  const parameters: string[] = samplingKeys.flatMap((key) =>
    profile[key] === undefined ? [] : [samplingFields[key].parameter],
  );
  if (profile.reasoning) parameters.push('reasoning');
  return parameters;
}

/** The SDK's reasoning type lacks `max` and toggle-only requests, but extraBody forwards them. */
export function reasoningParameter({ reasoning }: ResolvedModelProfile) {
  if (reasoning?.mode === 'effort') return { effort: reasoning.effort };
  if (reasoning?.mode === 'budget') return { max_tokens: reasoning.tokens };
  if (reasoning?.mode === 'toggle') return { enabled: reasoning.enabled };
  return undefined;
}

export async function quoteOpenRouter(
  model: string,
  signal: AbortSignal,
  options?: {
    throttledProviders?: string[];
    requireTools?: boolean;
    plannerLoop?: boolean;
    imageCount?: number;
    profile?: ResolvedModelProfile;
    /** An upper bound on this request's input, when known. Otherwise the full context is priced. */
    maxInputTokens?: number;
  },
  fetchImpl = fetch,
): Promise<InferenceQuote | undefined> {
  // A dynamic alias cannot be quoted against another model's endpoints.
  if (!/^[\w.-]+\/[\w.-]+(?::[\w.-]+)?$/.test(model)) return;
  const profile = options?.profile ?? { modelId: model, maxOutputTokens: defaultOutputTokens };
  const required = [
    options?.plannerLoop ? 'tool_choice' : 'structured_outputs',
    'max_tokens',
    ...explicitParameters(profile),
  ];
  if (options?.requireTools) required.push('tools');
  try {
    const response = await fetchImpl(`https://openrouter.ai/api/v1/models/${model}/endpoints`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      cache: 'no-store',
    });
    if (!response.ok) return;
    const { data } = modelEndpoints.parse(await response.json());
    if (data.id !== model && (data.id !== undefined || model.includes(':'))) return;
    const supportsImages = data.architecture?.input_modalities?.includes('image') === true;
    const quotes = data.endpoints.flatMap((entry) => {
      const result = endpoint.safeParse(entry);
      if (!result.success) return [];
      const { tag, context_length, max_completion_tokens, pricing, supported_parameters } =
        result.data;
      const supported = new Set(supported_parameters);
      if (
        required.some((parameter) => !supported.has(parameter)) ||
        profile.maxOutputTokens > Math.min(context_length, max_completion_tokens ?? context_length)
      ) {
        return [];
      }
      // A quote must cover long-context and time-based prices as well as the base rates.
      const rates = [pricing, ...(pricing.overrides ?? [])];
      const inputRate = Math.max(
        ...rates.flatMap((entry) => [
          entry.prompt ?? 0,
          entry.input_cache_read ?? 0,
          entry.input_cache_write ?? 0,
          entry.input_cache_write_1h ?? 0,
        ]),
      );
      const promptRate = Math.max(...rates.map((entry) => entry.prompt ?? 0));
      const completionRate = Math.max(...rates.map((entry) => entry.completion ?? 0));
      const reasoningRate = Math.max(...rates.map((entry) => entry.internal_reasoning ?? 0));
      const requestRate = Math.max(...rates.map((entry) => entry.request ?? 0));
      // Bound separately priced reasoning without assuming that it replaces completion charges.
      const outputRate = completionRate + reasoningRate;
      const upperBoundMicros = Math.ceil(
        (Math.min(context_length, options?.maxInputTokens ?? context_length) * inputRate +
          profile.maxOutputTokens * outputRate +
          requestRate +
          Math.min(4, options?.imageCount ?? 0) * Math.max(...rates.map((r) => r.image ?? 0))) *
          microsPerDollar,
      );
      if (!Number.isSafeInteger(upperBoundMicros)) return [];
      return [
        {
          endpoint: tag,
          ...(options?.maxInputTokens !== undefined && { contextLength: context_length }),
          ...(options?.imageCount ? { supportsImages } : {}),
          upperBoundMicros,
          maxPrice: {
            prompt: promptRate * microsPerDollar,
            completion: completionRate * microsPerDollar,
            request: requestRate,
          },
        },
      ];
    });
    return quotes.sort(
      (a, b) =>
        (options?.throttledProviders?.indexOf(upstreamProvider(a.endpoint)) ?? -1) -
          (options?.throttledProviders?.indexOf(upstreamProvider(b.endpoint)) ?? -1) ||
        a.upperBoundMicros - b.upperBoundMicros,
    )[0];
  } catch {
    return undefined;
  }
}

function invalidEvaluatorDecision(error: NoObjectGeneratedError) {
  // Preserve the failure category without forwarding provider text or nested exceptions.
  return new ProviderInferenceError('The evaluator returned an invalid structured decision.', {
    cause: error.finishReason === 'length' ? 'Output token limit reached' : 'Invalid model output',
  });
}

/**
 * The last provider call was refused before it generated anything, so it is not billed.
 * Earlier tool steps may have been.
 */
export class RejectedInference extends ProviderInferenceError {
  constructor(
    message: string,
    readonly priorCostMicros: number,
    readonly attemptedCalls: number,
  ) {
    super(message);
  }
}

export class RateLimitedInference extends RejectedInference {
  constructor(
    message: string,
    priorCostMicros: number,
    attemptedCalls: number,
    readonly retryAfter: string | undefined,
  ) {
    super(message, priorCostMicros, attemptedCalls);
  }
}

/** Statuses that refuse a request outright. A 5xx or timeout may still have been billed. */
export const rejectedStatuses = new Set([400, 404, 422]);
/** Chunks the SDK emits even when the provider generated nothing. */
const streamLifecycle = new Set(['start', 'start-step', 'error', 'finish-step', 'finish']);

export async function settleRejection(
  error: unknown,
  settle: (micros: number, calls: number) => Promise<void>,
): Promise<never> {
  if (error instanceof RejectedInference)
    await settle(error.priorCostMicros, error.attemptedCalls - 1);
  throw error;
}

export function openRouterInference(apiKey: string, fetchImpl?: typeof fetch): ModelCall {
  const provider = createOpenRouter({ apiKey, fetch: fetchImpl });
  const call: ModelCall = async (request) => {
    const {
      model,
      profile = { modelId: model, maxOutputTokens: defaultOutputTokens },
      input,
      signal,
      quote,
      tools,
      maxToolSteps,
      beforeProviderCall,
      telemetry,
    } = request;
    const system = agentClock(request.timeZone) + '\n' + request.system;
    const hasTools = Boolean(tools && Object.keys(tools).length);
    const toolSteps = maxToolSteps ?? 10;
    const schema = simulationDecisionSchema(request);
    const splitStructuredOutputFromTools =
      hasTools && !modelSupportsStructuredOutputWithTools(model);
    const reasoning = reasoningParameter(profile);
    const strict =
      hasTools ||
      profile.maxOutputTokens !== defaultOutputTokens ||
      explicitParameters(profile).length > 0;
    const languageModel = provider(model, {
      usage: { include: true },
      plugins:
        request.stage === 'evaluator' && !request.onAnswerPreview
          ? [{ id: 'response-healing' }]
          : undefined,
      extraBody: reasoning ? { reasoning } : undefined,
      provider: quote
        ? {
            only: [quote.endpoint],
            allow_fallbacks: false,
            require_parameters: true,
            max_price: quote.maxPrice,
          }
        : strict
          ? { require_parameters: true }
          : undefined,
    });
    let attemptedCalls = 0;
    let completedCalls = 0;
    let priorCostMicros = 0;
    let streamedOutput = false;
    const beforeStep = async (stepNumber: number) => {
      signal.throwIfAborted();
      await beforeProviderCall?.(stepNumber);
      attemptedCalls = stepNumber + 1;
      streamedOutput = false;
    };
    const options = {
      onStepFinish: (step) => {
        // A stream that ends in an error still finishes its step.
        if (step.finishReason === 'error') return;
        completedCalls++;
        priorCostMicros += costMicrosFromSteps([step]) ?? quote?.upperBoundMicros ?? 0;
      },
      model: hasTools
        ? withStructuredOutputToolCompatibility(languageModel, {
            split: splitStructuredOutputFromTools,
          })
        : languageModel,
      instructions:
        request.images?.length && !quote?.supportsImages
          ? system +
            ' No image pixels were available to this model. Only report any supplied alt text as such.'
          : system,
      ...(request.images?.length && quote?.supportsImages
        ? {
            messages: [
              {
                role: 'user' as const,
                content: [
                  { type: 'text' as const, text: input },
                  ...request.images.map((image) => ({
                    type: 'file' as const,
                    mediaType: 'image',
                    data: new URL(image),
                  })),
                ],
              },
            ],
          }
        : { prompt: input }),
      tools: hasTools ? tools : undefined,
      // Structured output counts as a step; leave room for tool calls when attached.
      stopWhen: hasTools ? isStepCount(toolSteps + 1) : undefined,
      prepareStep: async ({ stepNumber }) => {
        await beforeStep(stepNumber);
        if (request.requirePublicSearch && stepNumber === 0)
          return { toolChoice: { type: 'tool' as const, toolName: 'treg_web_search' } };
        if (hasTools && stepNumber >= toolSteps) return { activeTools: [] };
      },
      output: Output.object({ schema }),
      maxOutputTokens: profile.maxOutputTokens,
      temperature: profile.temperature,
      topP: profile.topP,
      topK: profile.topK,
      frequencyPenalty: profile.frequencyPenalty,
      presencePenalty: profile.presencePenalty,
      maxRetries: 0,
      abortSignal: signal,
      telemetry: telemetry ?? { isEnabled: false },
    } satisfies Parameters<typeof generateText>[0];
    let response;
    try {
      if (request.plannerLoop && tools) {
        const finish = 'finish_response_plan';
        const plannerTools: ToolSet = {
          ...tools,
          [finish]: tool({
            description:
              'Return the final decision, including a reply draft or a reason to skip. Call this alone when no more evidence is needed.',
            inputSchema: schema,
          }),
        };
        const plan = await generateText({
          ...options,
          model: languageModel,
          instructions:
            options.instructions +
            ' Call an authorized lookup now if you need evidence. After reading its result, call finish_response_plan with your decision. If the post already supplies enough evidence, call finish_response_plan immediately. A plan to research is unfinished.',
          tools: plannerTools,
          output: undefined,
          toolChoice: 'required',
          prepareStep: async ({ stepNumber }) => {
            await beforeStep(stepNumber);
            if (stepNumber >= toolSteps) return { activeTools: [finish] };
            if (stepNumber === 0 && request.requirePublicSearch)
              return { activeTools: ['treg_web_search'] };
          },
        });
        const last = plan.steps.at(-1)?.toolCalls ?? [];
        if (last.length !== 1 || last[0]?.toolName !== finish)
          throw new ProviderInferenceError(
            plan.finishReason === 'length'
              ? 'Response planner reached the model output token limit.'
              : 'Response planner ended without a final decision tool call.',
          );
        const parsed = schema.safeParse(last[0].input);
        if (!parsed.success)
          throw new ProviderInferenceError('Response planner returned an invalid final decision.');
        response = { output: parsed.data, usage: plan.totalUsage, steps: plan.steps };
      } else {
        response = request.onAnswerPreview
          ? await streamAdminAnswer()
          : await generateText(options);
      }
    } catch (error) {
      if (isStructuredOutputWithToolsError(error)) {
        throw new ProviderInferenceError(structuredOutputWithToolsErrorMessage, { cause: error });
      }
      // Streaming reports a refusal inside an HTTP 200 response, which is not an APICallError.
      const streamFailure = StreamProviderError.isInstance(error);
      if (streamFailure || APICallError.isInstance(error)) {
        const status = error.statusCode;
        const categories: Record<number, string> = {
          400: 'request rejected',
          401: 'authorization failed',
          402: 'insufficient credit',
          403: 'access denied',
          404: 'model or endpoint unavailable',
          408: 'timeout',
          422: 'request rejected',
          429: 'rate limit',
          504: 'upstream timeout',
        };
        const category =
          (status && categories[status]) ||
          (status && status >= 500 ? 'upstream service failure' : 'provider request failed');
        // The pinned slug comes from our own quote, so naming it exposes no provider text.
        const details = [
          status && `HTTP ${status}`,
          quote && upstreamProvider(quote.endpoint),
        ].filter(Boolean);
        const message = `OpenRouter ${request.stage ?? 'model'}: ${category}${details.length ? ` (${details.join(', ')})` : ''}.`;
        if (status && attemptedCalls === completedCalls + 1 && !streamedOutput) {
          if (status === 429)
            throw new RateLimitedInference(
              message,
              priorCostMicros,
              attemptedCalls,
              streamFailure ? undefined : error.responseHeaders?.['retry-after'],
            );
          if (rejectedStatuses.has(status))
            throw new RejectedInference(message, priorCostMicros, attemptedCalls);
        }
        throw new ProviderInferenceError(message);
      }
      if (request.stage === 'evaluator' && NoObjectGeneratedError.isInstance(error)) {
        throw invalidEvaluatorDecision(error);
      }
      if (NoObjectGeneratedError.isInstance(error))
        throw new ProviderInferenceError(
          error.finishReason === 'length'
            ? 'Model output token limit reached before the decision was complete.'
            : 'The model returned an invalid structured decision.',
        );
      if (error instanceof Error && error.name === 'TimeoutError')
        throw new ProviderInferenceError('OpenRouter request timed out.');
      throw error;
    }

    async function streamAdminAnswer() {
      let streamError: Error | undefined;
      const stream = streamText({
        ...options,
        onChunk: ({ chunk }) => {
          if (!streamLifecycle.has(chunk.type)) streamedOutput = true;
        },
        onError: ({ error }) => {
          streamError ??= error instanceof Error ? error : new Error('Model stream failed.');
        },
      });
      let previous = '';
      let nextPreviewAt = 0;
      for await (const partial of stream.partialOutputStream) {
        if (!('answer' in partial) || typeof partial.answer !== 'string') continue;
        const answer = partial.answer.slice(0, 8000);
        if (answer === previous || Date.now() < nextPreviewAt) continue;
        previous = answer;
        nextPreviewAt = Date.now() + 300;
        await request.onAnswerPreview?.(answer);
      }
      if (streamError) throw streamError;
      return {
        output: await stream.output,
        usage: await stream.totalUsage,
        steps: await stream.steps,
      };
    }

    const { relationshipNote, memoryCandidates, ...decision } =
      response.output as typeof response.output & {
        relationshipNote?: ReturnType<typeof relationshipDecisionSchema.parse>['relationshipNote'];
        memoryCandidates?: unknown[];
      };
    return {
      decision,
      memoryCandidates,
      relationshipNote,
      inputTokens: response.usage.inputTokens ?? 0,
      outputTokens: response.usage.outputTokens ?? 0,
      // Only bill a complete sum — partial metadata would release reserved spend for unpriced steps.
      costMicros: costMicrosFromSteps(response.steps),
      providerCalls: Math.max(1, response.steps.length),
    };
  };
  call.quote = (model, signal, options) => quoteOpenRouter(model, signal, options, fetchImpl);
  return call;
}

const stepCostSchema = z.object({
  usage: z.object({
    cost: z
      .number()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER / microsPerDollar),
  }),
});

/** Sum OpenRouter step costs only when every step has valid cost metadata. */
export function costMicrosFromSteps(
  steps: readonly { providerMetadata?: unknown }[],
): number | undefined {
  if (!steps.length) return undefined;
  let costDollars = 0;
  for (const step of steps) {
    const metadata =
      step.providerMetadata &&
      typeof step.providerMetadata === 'object' &&
      'openrouter' in step.providerMetadata
        ? (step.providerMetadata as { openrouter?: unknown }).openrouter
        : undefined;
    const parsed = stepCostSchema.safeParse(metadata);
    if (!parsed.success) return undefined;
    costDollars += parsed.data.usage.cost;
  }
  return Math.ceil(costDollars * microsPerDollar);
}
