import { z } from 'zod';

import {
  minimumReasoningTokens,
  type ModelChannel,
  modelIdSchema,
  type ModelProfiles,
  type ModelStage,
  modelStageLabels,
  modelStages,
  reasoningEfforts,
  resolveModelProfile,
  samplingFields,
  samplingKeys,
} from '@/lib/runtime/model-profiles';

const catalogModel = z.object({
  id: modelIdSchema,
  name: z.string().max(200),
  supported_parameters: z.array(z.string()).optional(),
  reasoning: z
    .object({
      supported_efforts: z.array(z.string()).nullable().optional(),
      supports_max_tokens: z.boolean().optional(),
      mandatory: z.boolean().optional(),
    })
    .optional(),
});

export type ModelCapability = {
  id: string;
  name: string;
  sampling: (typeof samplingKeys)[number][];
  /** False when OpenRouter does not list tool calling for the model. */
  tools: boolean;
  reasoning?: {
    efforts: (typeof reasoningEfforts)[number][];
    budget: boolean;
    mandatory: boolean;
  };
};

export function parseModelCatalog(payload: unknown): ModelCapability[] {
  const { data } = z.object({ data: z.array(z.unknown()) }).parse(payload);
  const models = data.flatMap((entry) => {
    const parsed = catalogModel.safeParse(entry);
    if (!parsed.success) return [];
    const { id, name, supported_parameters, reasoning } = parsed.data;
    const advertised = reasoning?.supported_efforts;
    const efforts = new Set(advertised ?? []);
    const parameters = new Set(supported_parameters);
    return [
      {
        id,
        name,
        sampling: samplingKeys.filter((key) => parameters.has(samplingFields[key].parameter)),
        tools: parameters.has('tools'),
        reasoning: reasoning
          ? {
              efforts: reasoningEfforts.filter(
                (effort) => advertised === null || efforts.has(effort),
              ),
              budget: reasoning.supports_max_tokens === true,
              mandatory: reasoning.mandatory === true,
            }
          : undefined,
      },
    ];
  });
  if (!models.length) throw new Error('OpenRouter returned an empty model catalog.');
  return models;
}

export type ModelProfileIssue = {
  channel?: string;
  stage: ModelStage | 'browser';
  message: string;
};

/** The browser model drives tool calls, so a changed one must be listed with tool support. */
function browserModelIssues(
  profiles: ModelProfiles,
  saved: ModelProfiles,
  models: ReadonlyMap<string, ModelCapability>,
): ModelProfileIssue[] {
  const modelId = profiles.defaults.browser?.modelId.trim();
  if (!modelId || !models.size || modelId === saved.defaults.browser?.modelId.trim()) return [];
  const capability = models.get(modelId);
  if (!capability) {
    return [{ stage: 'browser', message: 'This model is not in the OpenRouter catalog.' }];
  }
  return capability.tools
    ? []
    : [{ stage: 'browser', message: 'The browser model must support tool calling.' }];
}

export function modelProfileIssues(
  profiles: ModelProfiles,
  saved: ModelProfiles,
  channels: readonly ModelChannel[],
  catalog: readonly ModelCapability[],
): ModelProfileIssue[] {
  const models = new Map(catalog.map((model) => [model.id, model]));
  const stagesByChannel = new Map(channels.map(({ id, stages }) => [id, new Set(stages)]));
  const targets: { channel?: string; stage: ModelStage }[] = modelStages.map((stage) => ({
    stage,
  }));
  for (const [channel, rows] of Object.entries(profiles.overrides)) {
    for (const stage of modelStages) {
      if (rows[stage]) targets.push({ channel, stage });
    }
  }
  const stageIssues = targets.flatMap((target) => {
    const { channel, stage } = target;
    const issue = (message: string) => ({ ...target, message });
    if (channel && !stagesByChannel.get(channel)?.has(stage)) {
      return [issue('This channel does not run this stage.')];
    }
    const effective = resolveModelProfile(profiles, stage, channel);
    const previous = resolveModelProfile(saved, stage, channel);
    const draft = channel ? profiles.overrides[channel]?.[stage] : profiles.defaults[stage];
    const savedDraft = channel ? saved.overrides[channel]?.[stage] : saved.defaults[stage];
    const capability = models.get(effective.modelId.trim());
    const supportedSampling = new Set(capability?.sampling);
    const issues: ModelProfileIssue[] = [];
    const reasoning = effective.reasoning;
    if (reasoning?.mode === 'budget') {
      if (reasoning.tokens >= effective.maxOutputTokens) {
        issues.push(issue('The reasoning budget must be lower than the output cap.'));
      } else if (reasoning.tokens < minimumReasoningTokens(effective.modelId)) {
        issues.push(issue('This model requires at least 1,024 reasoning tokens.'));
      }
    }
    if (
      reasoning &&
      (effective.modelId !== previous.modelId ||
        JSON.stringify(reasoning) !== JSON.stringify(previous.reasoning) ||
        (draft?.reasoning &&
          JSON.stringify(draft.reasoning) !== JSON.stringify(savedDraft?.reasoning)))
    ) {
      const support = capability?.reasoning;
      const supported =
        support &&
        (reasoning.mode === 'effort'
          ? support.efforts.includes(reasoning.effort)
          : reasoning.mode === 'budget'
            ? support.budget
            : reasoning.enabled || !support.mandatory);
      if (!supported)
        issues.push(issue('Reasoning settings could not be verified for this model.'));
    }
    for (const key of samplingKeys) {
      if (
        effective[key] !== undefined &&
        (effective.modelId !== previous.modelId ||
          effective[key] !== previous[key] ||
          (typeof draft?.[key] === 'number' && draft[key] !== savedDraft?.[key])) &&
        !supportedSampling.has(key)
      ) {
        issues.push(issue(`${samplingFields[key].label} could not be verified for this model.`));
      }
    }
    return issues;
  });
  return [...stageIssues, ...browserModelIssues(profiles, saved, models)];
}

export function modelProfileIssueLabel(
  issue: ModelProfileIssue,
  channels: readonly ModelChannel[],
) {
  if (issue.stage === 'browser') return 'Browser';
  const channel = channels.find(({ id }) => id === issue.channel);
  const label = channel?.label ?? issue.channel;
  return label ? `${label} · ${modelStageLabels[issue.stage]}` : modelStageLabels[issue.stage];
}
