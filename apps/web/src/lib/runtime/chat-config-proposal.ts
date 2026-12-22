import { z } from 'zod';

import { type AgentConfig, configFields, configSchema, configValues } from '@/lib/runtime/config';
import { modelIdSchema } from '@/lib/runtime/model-profiles';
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
      change('readingModel', modelIdSchema),
      change('xDiscoveryPaused', z.boolean()),
      change('xSearchQuerySettings', z.array(xSearchQuerySchema).max(10)),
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
  ['readingModel', 'Delegated reading model'],
  ['xSearchQuerySettings', 'Suggested X searches'],
  ['xDiscoveryPaused', 'Stop suggesting X searches'],
]);

function displayValue(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

/** Both the review card and the write use the immutable configuration attached to the turn. */
export function reviewableChatConfig(base: AgentConfig, rawChanges: unknown) {
  const changes = chatConfigChanges.safeParse(rawChanges);
  if (!changes.success || !changes.data.length) return null;
  const patch = Object.fromEntries(changes.data.map(({ field, value }) => [field, value]));
  const next = configSchema.safeParse({ ...base, ...patch });
  const previous = configSchema.safeParse(base);
  if (!next.success || !previous.success) return null;

  const config = { ...base };
  const defaults = { ...base.models.defaults };
  const diff = changes.data.flatMap<{
    label: string;
    field: ChatConfigChanges[number]['field'];
    before: string;
    after: string;
  }>(({ field, value }) => {
    const label = labels.get(field)!;
    if (field === 'mainModel' || field === 'readingModel') {
      const stage = field === 'mainModel' ? 'main' : 'reading';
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
  // Query aliases track the reviewed list.
  if (diff.some(({ field }) => field === 'xSearchQuerySettings')) {
    config.xSearchQuery = next.data.xSearchQuery;
    config.xSearchQueries = next.data.xSearchQueries;
  }
  config.models = { defaults };
  return { config, diff };
}
