import { z } from 'zod';

export const modelStages = ['main', 'reading'] as const;
export type ModelStage = (typeof modelStages)[number];
export const modelStageLabels = { main: 'Main', reading: 'Delegated reading' };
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
export const modelProfilesSchema = z.strictObject({
  defaults: z.strictObject({
    main: profileSchema,
    /** Does the tasks the agent delegates, whose reports are advice. */
    reading: profileSchema,
    /** Drives browser sessions; the main model is used when it is not set. */
    browser: profileSchema.optional(),
  }),
});

export type ModelProfile = z.infer<typeof profileSchema>;
export type ModelProfiles = z.infer<typeof modelProfilesSchema>;
export type ResolvedModelProfile = ModelProfile & { maxOutputTokens: number };
export function minimumReasoningTokens(modelId: string) {
  return modelId.startsWith('anthropic/') ? 1024 : 1;
}

export function describeReasoning(reasoning: ModelProfile['reasoning']) {
  if (!reasoning) return 'Provider default';
  if (reasoning.mode === 'effort') return reasoning.effort;
  if (reasoning.mode === 'budget') return `${reasoning.tokens.toLocaleString()} tokens`;
  return reasoning.enabled ? 'On' : 'Off';
}

/** The browser uses the main model unless it has its own. */
export function resolveModelProfile(
  { defaults }: ModelProfiles,
  stage: ModelStage | 'browser',
): ResolvedModelProfile {
  const profile = defaults[stage] ?? defaults.main;
  return { ...profile, maxOutputTokens: profile.maxOutputTokens ?? defaultOutputTokens };
}
