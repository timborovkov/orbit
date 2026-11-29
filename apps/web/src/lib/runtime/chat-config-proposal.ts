import { z } from 'zod';

import {
  configFields,
  configSchema,
  configValues,
  type StoredAgentConfig,
} from '@/lib/runtime/config';
import { modelIdSchema, modelProfiles } from '@/lib/runtime/model-profiles';
import { discoveryFiltersSchema } from '@/lib/runtime/x/discovery-filters';
import { configuredXQueries, xSearchQuerySchema } from '@/lib/runtime/x/search-query';

const change = <K extends string, V extends z.ZodType>(field: K, value: V) =>
  z.strictObject({ field: z.literal(field), value });

const fields = configValues.shape;
export const chatConfigChanges = z
  .array(
    z.union([
      change('name', fields.name),
      change('mission', fields.mission),
      change('role', fields.role),
      change('personality', fields.personality),
      change('instructions', fields.instructions),
      change('engagementCriteria', fields.engagementCriteria),
      change('mainModel', modelIdSchema),
      change('evaluatorModel', modelIdSchema),
      change('xDiscoveryPaused', z.boolean()),
      change('xDiscoveryMaxPostsPerPoll', fields.xDiscoveryMaxPostsPerPoll.unwrap()),
      change('xSearchQuerySettings', z.array(xSearchQuerySchema).max(10)),
      change('xDiscoveryFilters', discoveryFiltersSchema),
    ]),
  )
  .max(12)
  .refine(
    (changes) => new Set(changes.map(({ field }) => field)).size === changes.length,
    'Each field may be changed once.',
  );

export type ChatConfigChanges = z.infer<typeof chatConfigChanges>;
export type ChatConfigReview = { status: 'applied'; version: number } | { status: 'dismissed' };

const labels = new Map<string, string>([
  ...configFields,
  ['mainModel', 'Main model'],
  ['evaluatorModel', 'Incoming evaluator model'],
  ['xSearchQuerySettings', 'X search queries'],
  ['xDiscoveryPaused', 'Pause X discovery'],
  ['xDiscoveryMaxPostsPerPoll', 'Maximum posts per poll'],
  ['xDiscoveryFilters', 'Discovery filters'],
]);

function displayValue(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

/** Both the review card and the write use the immutable configuration attached to the turn. */
export function reviewableChatConfig(base: StoredAgentConfig, rawChanges: unknown) {
  const changes = chatConfigChanges.safeParse(rawChanges);
  if (!changes.success || !changes.data.length) return null;
  const patch = Object.fromEntries(changes.data.map(({ field, value }) => [field, value]));
  const next = configSchema.safeParse({ ...base, ...patch });
  const previous = configSchema.safeParse(base);
  if (!next.success || !previous.success) return null;

  const config = { ...base };
  const profiles = modelProfiles(base);
  const defaults = { ...profiles.defaults };
  const diff = changes.data.flatMap<{
    label: string;
    field: ChatConfigChanges[number]['field'];
    before: string;
    after: string;
  }>(({ field, value }) => {
    const label = labels.get(field)!;
    if (field === 'mainModel' || field === 'evaluatorModel') {
      const stage = field === 'mainModel' ? 'main' : 'evaluator';
      const before = defaults[stage];
      if (before.modelId === value) return [];
      const after = { modelId: value, maxOutputTokens: before.maxOutputTokens };
      defaults[stage] = after;
      const settingsChanged = Object.keys(before).some(
        (key) => key !== 'modelId' && key !== 'maxOutputTokens',
      );
      return [
        {
          label,
          field,
          before: settingsChanged ? displayValue(before) : before.modelId,
          after: settingsChanged ? displayValue(after) : after.modelId,
        },
      ];
    }
    const before = displayValue(
      field === 'xSearchQuerySettings'
        ? configuredXQueries(previous.data)
        : typeof base[field] === 'string'
          ? base[field]
          : previous.data[field],
    );
    const after = displayValue(next.data[field]);
    if (before === after) return [];
    Object.assign(config, { [field]: next.data[field] });
    return [{ label, field, before, after }];
  });
  if (!diff.length) return null;
  // Preserve unrelated stored values, including legacy fields. Query aliases track the reviewed list.
  if (diff.some(({ field }) => field === 'xSearchQuerySettings')) {
    config.xSearchQuery = next.data.xSearchQuery;
    config.xSearchQueries = next.data.xSearchQueries;
  }
  if (
    defaults.main !== profiles.defaults.main ||
    defaults.evaluator !== profiles.defaults.evaluator
  ) {
    const models = { ...profiles, defaults };
    if ('models' in config) return { config: { ...config, models }, diff };
    const { mainModel: _main, evaluatorModel: _evaluator, ...rest } = config;
    return { config: { ...rest, models }, diff };
  }
  return { config, diff };
}
