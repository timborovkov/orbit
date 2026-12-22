import { z } from 'zod';

import { modelProfilesSchema } from '@/lib/runtime/model-profiles';
import { routineSettings } from '@/lib/runtime/routines/settings';
import { timeWindow, timeZoneName } from '@/lib/runtime/time-zone';
import {
  clampDiscoveryMaxPosts,
  X_DISCOVERY_DEFAULT_MAX_POSTS,
} from '@/lib/runtime/x/discovery-cost';
import {
  type DiscoveryFilters,
  discoveryFiltersSchema,
  normalizeDiscoveryFilters,
} from '@/lib/runtime/x/discovery-filters';
import { xSearchQuerySchema } from '@/lib/runtime/x/search-query';

const prose = z.string().trim().max(12000);
const searchQuery = z.string().trim().min(1).max(512);

/**
 * Normalize legacy `xSearchQuery` string into `xSearchQueries` array and clamp poll caps.
 * Existing configuration JSON remains readable without a DB migration.
 * Missing discovery filters receive the versioned defaults (including 2h max age).
 */
function normalizeDiscoveryConfig(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const input = raw as Record<string, unknown>;
  const next: Record<string, unknown> = { ...input };

  if (Array.isArray(next.xSearchQuerySettings)) {
    next.xSearchQueries =
      z
        .array(xSearchQuerySchema)
        .max(10)
        .safeParse(next.xSearchQuerySettings)
        .data?.map((row) => row.query) ?? [];
  } else if (!Array.isArray(next.xSearchQueries)) {
    const legacy = typeof next.xSearchQuery === 'string' ? next.xSearchQuery.trim() : '';
    next.xSearchQueries = legacy ? [legacy] : [];
  } else {
    next.xSearchQueries = (next.xSearchQueries as unknown[])
      .filter((value): value is string => typeof value === 'string')
      .map((value) => value.trim())
      .filter(Boolean)
      .slice(0, 10);
  }

  // Keep a derived single-string field for older readers / snapshots.
  const queries = next.xSearchQueries as string[];
  next.xSearchQuery = queries[0] ?? '';

  if (typeof next.xDiscoveryPaused !== 'boolean') {
    next.xDiscoveryPaused = false;
  }

  next.xDiscoveryMaxPostsPerPoll = clampDiscoveryMaxPosts(
    typeof next.xDiscoveryMaxPostsPerPoll === 'number'
      ? next.xDiscoveryMaxPostsPerPoll
      : X_DISCOVERY_DEFAULT_MAX_POSTS,
  );

  next.xDiscoveryFilters = normalizeDiscoveryFilters(next.xDiscoveryFilters);

  return next;
}

/** Limits the policy gateway and delivery enforce, whatever the agent decides. */
const agentLimits = z.object({
  /** The least time between an incoming message and the agent's answer to it. */
  responseDelaySeconds: z.number().int().min(0).max(86_400).default(60),
  /** Nothing leaves during these hours, in the agent's time zone. It waits until they end. */
  quietHours: timeWindow.optional(),
  maxPostsPerDay: z.number().int().min(1).max(24).optional(),
  /** The least time between two posts. */
  postSpacingHours: z.number().min(0).max(168).optional(),
});
export type AgentLimits = z.infer<typeof agentLimits>;
export const defaultLimits = agentLimits.parse({});

export const configValues = z.object({
  name: z.string().trim().min(1).max(80),
  role: prose,
  personality: prose,
  mission: z.string().trim().max(2000),
  instructions: prose,
  engagementCriteria: prose,
  /**
   * Admin-authored X recent-search queries (up to 10).
   * Empty list disables discovery polling. Legacy single `xSearchQuery` is mapped in.
   */
  xSearchQuerySettings: z.array(xSearchQuerySchema).max(10).optional(),
  xSearchQueries: z.array(searchQuery).max(10).default([]),
  /** Derived first query for compatibility with templates and older snapshots. */
  xSearchQuery: z.string().trim().max(512).default(''),
  /** When true, keep queries but skip live polling until resumed. */
  xDiscoveryPaused: z.boolean().default(false),
  /** Soft cap on posts persisted/evaluated per poll across all queries. */
  xDiscoveryMaxPostsPerPoll: z.number().int().min(1).max(50).default(X_DISCOVERY_DEFAULT_MAX_POSTS),
  /** Deterministic discovery filters applied before relevance and LLM evaluation. */
  xDiscoveryFilters: discoveryFiltersSchema.default(() => normalizeDiscoveryFilters(undefined)),
  routines: routineSettings.optional(),
  /** Where the agent's day starts and ends. UTC when unset. */
  timeZone: timeZoneName.optional(),
  limits: agentLimits.optional(),
  models: modelProfilesSchema,
});
export const configSchema = z.preprocess((raw) => {
  const normalized = normalizeDiscoveryConfig(raw);
  if (!normalized || typeof normalized !== 'object' || Array.isArray(normalized)) {
    return normalized;
  }
  const next = normalized as Record<string, unknown>;
  if (next.models === undefined) {
    next.models = {
      defaults: {
        evaluator: { modelId: next.evaluatorModel },
        main: { modelId: next.mainModel },
      },
    };
  }
  return next;
}, configValues);
/** The settings an administrator edits and saves together. Each saves without touching the others. */
export const configSections = {
  brief: ['name', 'role', 'personality', 'mission', 'instructions', 'engagementCriteria'],
  discovery: [
    'xSearchQuerySettings',
    'xSearchQueries',
    'xSearchQuery',
    'xDiscoveryPaused',
    'xDiscoveryMaxPostsPerPoll',
    'xDiscoveryFilters',
  ],
  models: ['models'],
} as const satisfies Record<string, readonly (keyof z.infer<typeof configValues>)[]>;
export type ConfigSection = keyof typeof configSections;

export const configSectionSchemas = {
  brief: configValues.pick({
    name: true,
    role: true,
    personality: true,
    mission: true,
    instructions: true,
    engagementCriteria: true,
  }),
  discovery: z.preprocess(
    normalizeDiscoveryConfig,
    configValues.pick({
      xSearchQuerySettings: true,
      xSearchQueries: true,
      xSearchQuery: true,
      xDiscoveryPaused: true,
      xDiscoveryMaxPostsPerPoll: true,
      xDiscoveryFilters: true,
    }),
  ),
  models: configValues.pick({ models: true }),
};
export type AgentConfig = z.infer<typeof configSchema>;
export type StoredAgentConfig = Omit<AgentConfig, 'models'> &
  (Pick<AgentConfig, 'models'> | { mainModel: string; evaluatorModel: string });

export function discoveryQueries(
  config: Partial<Pick<AgentConfig, 'xSearchQueries' | 'xSearchQuery'>>,
): string[] {
  if (config.xSearchQueries?.length) return config.xSearchQueries;
  const legacy = config.xSearchQuery?.trim();
  return legacy ? [legacy] : [];
}

/** Discovery settings from stored configuration JSON, including legacy single-query records. */
export function discoverySettings(raw: unknown): {
  queries: string[];
  paused: boolean;
  maxPosts: number;
  filters: DiscoveryFilters;
} {
  const normalized = normalizeDiscoveryConfig(raw) as Partial<AgentConfig> | null | undefined;
  const config = normalized && typeof normalized === 'object' ? normalized : {};
  return {
    queries: discoveryQueries(config),
    paused: config.xDiscoveryPaused === true,
    maxPosts: clampDiscoveryMaxPosts(config.xDiscoveryMaxPostsPerPoll),
    filters: normalizeDiscoveryFilters(config.xDiscoveryFilters),
  };
}

export const configFields = [
  ['name', 'Name'],
  ['role', 'Role'],
  ['personality', 'Personality'],
  ['mission', 'Mission'],
  ['instructions', 'Instructions'],
  ['engagementCriteria', 'Who to respond to'],
  ['xSearchQuery', 'X search query'],
] as const;
