import { configSchema, type ConfigSection, configSectionSchemas } from '@/lib/runtime/config';
import { compactModelProfiles } from '@/lib/runtime/model-profiles';
import { clampDiscoveryMaxPosts } from '@/lib/runtime/x/discovery-cost';
import { normalizeDiscoveryFilters } from '@/lib/runtime/x/discovery-filters';

function parseFiltersField(raw: FormDataEntryValue | null) {
  if (typeof raw !== 'string' || !raw.trim()) return normalizeDiscoveryFilters(undefined);
  try {
    return normalizeDiscoveryFilters(JSON.parse(raw) as unknown);
  } catch {
    return normalizeDiscoveryFilters(undefined);
  }
}

/** The multi-value discovery fields as submitted, before the schema normalizes them. */
function discoveryInput(form: FormData) {
  const queries = form
    .getAll('xSearchQuery')
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 10);

  const settings = form.get('xSearchQuerySettings');
  let xSearchQuerySettings: unknown;
  if (typeof settings === 'string') {
    try {
      xSearchQuerySettings = JSON.parse(settings);
    } catch {
      xSearchQuerySettings = null;
    }
  }
  const paused = form.get('xDiscoveryPaused');
  const maxRaw = form.get('xDiscoveryMaxPostsPerPoll');
  return {
    xSearchQuerySettings,
    xSearchQueries: queries,
    xSearchQuery: queries[0] ?? '',
    xDiscoveryPaused: paused === 'true' ? true : paused === 'false' ? false : (paused ?? undefined),
    xDiscoveryFilters: parseFiltersField(form.get('xDiscoveryFilters')),
    ...(typeof maxRaw === 'string' && maxRaw.trim()
      ? { xDiscoveryMaxPostsPerPoll: clampDiscoveryMaxPosts(Number(maxRaw)) }
      : {}),
  };
}

function modelsInput(form: FormData): unknown {
  const field = form.get('models');
  if (field === null) return undefined;
  try {
    return typeof field === 'string' ? JSON.parse(field) : null;
  } catch {
    return null;
  }
}

/** Parse agent/template configuration forms, including multi-value discovery fields. */
export function parseConfigForm(form: FormData, overrides: Record<string, unknown> = {}) {
  const parsed = configSchema.safeParse({
    ...Object.fromEntries(form.entries()),
    ...overrides,
    models: modelsInput(form),
    ...discoveryInput(form),
  });
  if (parsed.success) parsed.data.models = compactModelProfiles(parsed.data.models);
  return parsed;
}

/** Parse what an agent searches for, which its search activity saves. */
export function parseDiscoveryForm(form: FormData) {
  return configSectionSchemas.discovery.safeParse(discoveryInput(form));
}

/** Parse one separately saved part of an agent's configuration. */
export function parseConfigSection(section: Exclude<ConfigSection, 'discovery'>, form: FormData) {
  if (section === 'brief')
    return configSectionSchemas.brief.safeParse(Object.fromEntries(form.entries()));
  const parsed = configSectionSchemas.models.safeParse({ models: modelsInput(form) });
  if (parsed.success) parsed.data.models = compactModelProfiles(parsed.data.models);
  return parsed;
}
