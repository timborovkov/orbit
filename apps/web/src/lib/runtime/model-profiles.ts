import { z } from 'zod';

export const modelStages = ['evaluator', 'main'] as const;
export type ModelStage = (typeof modelStages)[number];
export const modelStageLabels = { evaluator: 'Incoming evaluator', main: 'Main' };
export const defaultOutputTokens = 3000;
// Admin chat sends this as a structured-output schema. Some providers (Relace) reject a string that
// has both a pattern and separate length bounds, so the pattern carries the length.
export const modelIdSchema = z
  .string()
  .trim()
  .regex(/^[\w./:@+~-]{1,160}$/);
export const reasoningEfforts = ['max', 'xhigh', 'high', 'medium', 'low', 'minimal'] as const;
const reasoningSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('effort'), effort: z.enum(reasoningEfforts) }),
  z.object({ mode: z.literal('budget'), tokens: z.int().positive() }),
  z.object({ mode: z.literal('toggle'), enabled: z.boolean() }),
]);

export const samplingFields = {
  temperature: { label: 'Temperature', parameter: 'temperature', min: 0, max: 2 },
  topP: { label: 'Top P', parameter: 'top_p', min: 0, max: 1 },
  topK: { label: 'Top K', parameter: 'top_k', min: 0, max: Number.MAX_SAFE_INTEGER },
  frequencyPenalty: { label: 'Frequency penalty', parameter: 'frequency_penalty', min: -2, max: 2 },
  presencePenalty: { label: 'Presence penalty', parameter: 'presence_penalty', min: -2, max: 2 },
} as const;
export type SamplingField = keyof typeof samplingFields;
export const samplingKeys = Object.keys(samplingFields) as SamplingField[];

const profileSchema = z.strictObject({
  modelId: modelIdSchema,
  maxOutputTokens: z.int().positive().optional(),
  reasoning: reasoningSchema.optional(),
  temperature: z.number().min(0).max(2).optional(),
  topP: z.number().min(0).max(1).optional(),
  topK: z.int().nonnegative().optional(),
  frequencyPenalty: z.number().min(-2).max(2).optional(),
  presencePenalty: z.number().min(-2).max(2).optional(),
});
const overrideSchema = profileSchema.partial().extend({
  reasoning: reasoningSchema.nullish(),
  temperature: profileSchema.shape.temperature.nullish(),
  topP: profileSchema.shape.topP.nullish(),
  topK: profileSchema.shape.topK.nullish(),
  frequencyPenalty: profileSchema.shape.frequencyPenalty.nullish(),
  presencePenalty: profileSchema.shape.presencePenalty.nullish(),
});
export const modelProfilesSchema = z.strictObject({
  defaults: z.strictObject({
    evaluator: profileSchema,
    main: profileSchema,
    /** Drives browser sessions; the main model is used when it is not set. */
    browser: profileSchema.optional(),
  }),
  overrides: z
    .record(
      z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/),
      z.strictObject({ evaluator: overrideSchema.optional(), main: overrideSchema.optional() }),
    )
    .default({}),
});

export type ModelProfile = z.infer<typeof profileSchema>;
export type ModelOverride = z.infer<typeof overrideSchema>;
export type ModelProfiles = z.infer<typeof modelProfilesSchema>;
export type ResolvedModelProfile = ModelProfile & { maxOutputTokens: number };
export type ModelChannel = { id: string; label: string; stages: readonly ModelStage[] };
export type ModelCallRecord = {
  channel: string | null;
  configurationId: string;
  stage: ModelStage;
  generation: number;
  profile: ResolvedModelProfile;
};

export function minimumReasoningTokens(modelId: string) {
  return modelId.startsWith('anthropic/') ? 1024 : 1;
}

export function describeReasoning(reasoning: ModelProfile['reasoning']) {
  if (!reasoning) return 'Provider default';
  if (reasoning.mode === 'effort') return reasoning.effort;
  if (reasoning.mode === 'budget') return `${reasoning.tokens.toLocaleString()} tokens`;
  return reasoning.enabled ? 'On' : 'Off';
}

export function modelProfiles(
  config: { models: ModelProfiles } | { evaluatorModel: string; mainModel: string },
): ModelProfiles {
  return 'models' in config
    ? config.models
    : {
        defaults: {
          evaluator: { modelId: config.evaluatorModel },
          main: { modelId: config.mainModel },
        },
        overrides: {},
      };
}

export function resolveModelProfile(
  profiles: ModelProfiles,
  stage: ModelStage,
  channel?: string,
): ResolvedModelProfile {
  const base = profiles.defaults[stage];
  const override = channel ? profiles.overrides[channel]?.[stage] : undefined;
  const modelId = override?.modelId ?? base.modelId;
  const inherited = modelId === base.modelId ? base : undefined;
  const result: ResolvedModelProfile = {
    modelId,
    maxOutputTokens: override?.maxOutputTokens ?? base.maxOutputTokens ?? defaultOutputTokens,
  };
  const reasoning = override?.reasoning === undefined ? inherited?.reasoning : override.reasoning;
  if (reasoning) result.reasoning = reasoning;
  for (const key of samplingKeys) {
    const value = override?.[key] === undefined ? inherited?.[key] : override[key];
    if (typeof value === 'number') result[key] = value;
  }
  return result;
}

export function compactModelProfiles(profiles: ModelProfiles): ModelProfiles {
  const overrides = Object.fromEntries(
    Object.entries(profiles.overrides).flatMap(([channel, rows]) => {
      const entries = modelStages.flatMap((stage) => {
        const row = rows[stage];
        return row && Object.values(row).some((value) => value !== undefined) ? [[stage, row]] : [];
      });
      return entries.length ? [[channel, Object.fromEntries(entries)]] : [];
    }),
  );
  return { ...profiles, overrides };
}

/** The model that drives browser sessions: the browser default, else the main model. */
export function resolveBrowserModelProfile(profiles: ModelProfiles): ResolvedModelProfile {
  const browser = profiles.defaults.browser;
  return browser
    ? { ...browser, maxOutputTokens: browser.maxOutputTokens ?? defaultOutputTokens }
    : resolveModelProfile(profiles, 'main');
}
