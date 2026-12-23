import type { APICallError } from 'ai';
import { z } from 'zod';

import {
  type ResolvedModelProfile,
  samplingFields,
  samplingKeys,
} from '@/lib/runtime/model-profiles';
import { upstreamProvider } from '@/lib/runtime/openrouter-routing';

/** One provider's price ceiling for a request, which is sent to that provider alone. */
export interface InferenceQuote {
  endpoint: string;
  contextLength: number;
  upperBoundMicros: number;
  maxPrice: { prompt: number; completion: number; request: number };
}

/** More than any current model counts for one image, whose address says nothing about its size. */
const maxImageTokens = 50_000;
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

interface QuoteOptions {
  requireTools?: boolean;
  /** An upper bound on this request's input, when known. Otherwise the full context is priced. */
  maxInputTokens?: number;
  imageCount?: number;
}

/** What each provider that can take this request would charge at most. */
async function quotes(
  profile: ResolvedModelProfile,
  signal: AbortSignal,
  options: QuoteOptions,
  fetchImpl: typeof fetch,
): Promise<InferenceQuote[]> {
  const model = profile.modelId;
  // A dynamic alias cannot be quoted against another model's endpoints.
  if (!/^[\w.-]+\/[\w.-]+(?::[\w.-]+)?$/.test(model)) return [];
  const required = ['tool_choice', 'max_tokens', ...explicitParameters(profile)];
  if (options.requireTools) required.push('tools');
  const images = options.imageCount ?? 0;
  const inputTokens =
    options.maxInputTokens === undefined
      ? Infinity
      : options.maxInputTokens + images * maxImageTokens;
  try {
    const response = await fetchImpl(`https://openrouter.ai/api/v1/models/${model}/endpoints`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      cache: 'no-store',
    });
    if (!response.ok) return [];
    const { data } = modelEndpoints.parse(await response.json());
    if (data.id !== model && (data.id !== undefined || model.includes(':'))) return [];
    return data.endpoints.flatMap((entry) => {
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
      const imageRate = Math.max(...rates.map((entry) => entry.image ?? 0));
      // Bound separately priced reasoning without assuming that it replaces completion charges.
      const outputRate = completionRate + reasoningRate;
      const upperBoundMicros = Math.ceil(
        (Math.min(context_length, inputTokens) * inputRate +
          profile.maxOutputTokens * outputRate +
          requestRate +
          images * imageRate) *
          microsPerDollar,
      );
      if (!Number.isSafeInteger(upperBoundMicros)) return [];
      return [
        {
          endpoint: tag,
          contextLength: context_length,
          upperBoundMicros,
          maxPrice: {
            prompt: promptRate * microsPerDollar,
            completion: completionRate * microsPerDollar,
            request: requestRate,
          },
        },
      ];
    });
  } catch {
    return [];
  }
}

export async function quoteOpenRouter(
  profile: ResolvedModelProfile,
  signal: AbortSignal,
  options: QuoteOptions & { throttledProviders?: string[] } = {},
  fetchImpl = fetch,
): Promise<InferenceQuote | undefined> {
  return (await quotes(profile, signal, options, fetchImpl)).sort(
    (a, b) =>
      (options.throttledProviders?.indexOf(upstreamProvider(a.endpoint)) ?? -1) -
        (options.throttledProviders?.indexOf(upstreamProvider(b.endpoint)) ?? -1) ||
      a.upperBoundMicros - b.upperBoundMicros,
  )[0];
}

/** The longest context a provider offers when OpenRouter chooses the provider itself. */
export async function openRouterContextLength(
  profile: ResolvedModelProfile,
  signal: AbortSignal,
  options: QuoteOptions,
  fetchImpl = fetch,
): Promise<number | undefined> {
  const lengths = (await quotes(profile, signal, options, fetchImpl)).map(
    ({ contextLength }) => contextLength,
  );
  return lengths.length ? Math.max(...lengths) : undefined;
}

/** Statuses that refuse a request before any model runs. 503 means that no provider took it. */
const rejectedStatuses = new Set([400, 401, 402, 403, 404, 422, 429, 503]);
const unsentCodes = new Set([
  'ConnectionRefused',
  'FailedToOpenSocket',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

/**
 * Whether a failed request certainly ran no model. After any other 5xx, a timeout or a lost
 * connection the provider may have done the work and billed it.
 */
export function refusedUnbilled({ statusCode, cause }: APICallError) {
  if (statusCode !== undefined) return rejectedStatuses.has(statusCode);
  const code = (cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && unsentCodes.has(code);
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
