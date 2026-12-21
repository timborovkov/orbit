import { z } from 'zod';

import { evaluateDiscoveryFilters } from '@/lib/runtime/x/discovery-filters/engine';
import type {
  DiscoveryFilters,
  DiscoveryPostSnapshot,
} from '@/lib/runtime/x/discovery-filters/types';
import type { XSearchRequest } from '@/lib/runtime/x/types';

export const xSearchQuerySchema = z.object({
  query: z.string().trim().min(1).max(512),
  maxAgeHours: z.number().min(0.25).max(168).optional(),
  postType: z.enum(['original', 'reply', 'both']).default('both'),
});
export type XSearchQuery = z.infer<typeof xSearchQuerySchema>;

export function configuredXQueries(config: {
  xSearchQueries?: string[];
  xSearchQuery?: string;
  xSearchQuerySettings?: XSearchQuery[];
}) {
  return (
    config.xSearchQuerySettings ??
    (config.xSearchQueries ?? [config.xSearchQuery ?? ''])
      .map((query) => query.trim())
      .filter(Boolean)
      .slice(0, 10)
      .map((query) => ({ query, postType: 'both' as const }))
  );
}

export function xQueryRequest(
  query: XSearchQuery,
  filters: DiscoveryFilters,
  now: Date,
  sinceId?: string | null,
): XSearchRequest {
  const maxAge = query.maxAgeHours ?? filters.maxPostAgeHours;
  return {
    query: query.query,
    postType: query.postType,
    ...(sinceId ? { sinceId } : {}),
    // Sent with a cursor too: the live adapter drops a cursor older than the horizon.
    ...(maxAge >= 168
      ? {}
      : { startTime: new Date(now.getTime() - maxAge * 3_600_000).toISOString() }),
  };
}

/** Older events predate query attribution and retain the agent-wide rules. */
export function matchedXQueries(payload: Record<string, unknown>, queries: XSearchQuery[]) {
  const matched = payload.discoveryQueries;
  if (!Array.isArray(matched)) return undefined;
  const expressions = new Set<unknown>(matched);
  return queries.filter((q) => expressions.has(q.query));
}

export function evaluateXQueryMatch(
  snapshot: DiscoveryPostSnapshot,
  filters: DiscoveryFilters,
  queries: XSearchQuery[] | undefined,
  now: Date,
) {
  if (!queries) return evaluateDiscoveryFilters(snapshot, filters, now);
  const matching = queries.filter(
    (q) =>
      q.postType === 'both' ||
      (q.postType === 'reply'
        ? (snapshot.isReply ?? snapshot.type === 'reply')
        : snapshot.type === 'original' && !snapshot.isReply),
  );
  if (!matching.length)
    return {
      pass: false,
      reasons: [
        queries.length
          ? 'Post type does not match the query.'
          : 'The matched search query was removed.',
      ],
    };
  // Every rule except age is agent-wide. Passing any matching query suffices.
  const maxPostAgeHours = Math.max(
    ...matching.map((q) => q.maxAgeHours ?? filters.maxPostAgeHours),
  );
  return evaluateDiscoveryFilters(snapshot, { ...filters, maxPostAgeHours }, now);
}
