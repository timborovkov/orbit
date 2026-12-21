import { activeConfiguration } from '@/lib/runtime/active-configuration';
import 'server-only';
import { desc, eq } from 'drizzle-orm';

import { db } from '@/lib/db';
import { configSchema } from '@/lib/runtime/config';
import { createXSearchAdapter } from '@/lib/runtime/x/adapter';
import {
  clampDiscoveryMaxPosts,
  X_DISCOVERY_PAGES_PER_QUERY,
} from '@/lib/runtime/x/discovery-cost';
import {
  applyDiscoveryFilters,
  type DiscoveryFilters,
  normalizeDiscoveryFilters,
} from '@/lib/runtime/x/discovery-filters';
import { loadRecentlyEngagedAuthorIds } from '@/lib/runtime/x/discovery-filters/server';
import { snapshotFromSearchPost } from '@/lib/runtime/x/discovery-filters/snapshot';
import { createFixtureXSearchAdapter } from '@/lib/runtime/x/fixture';
import {
  prefilterDiscoveryPosts,
  scoreDiscoveryRelevance,
} from '@/lib/runtime/x/relevance-prefilter';
import { xQueryRequest, type XSearchQuery } from '@/lib/runtime/x/search-query';
import { resolveXBearerToken } from '@/lib/runtime/x/settings';
import { agents, configurations } from '@/lib/schema';

export type DiscoveryPreviewPost = {
  id: string;
  text: string;
  authorUsername?: string;
  postType: 'original' | 'reply' | 'quote' | 'retweet';
  relevant: boolean;
  matchedTerms: string[];
  filterPass: boolean;
  filterReasons: string[];
};

export type DiscoveryPreviewResult = {
  error?: string;
  message?: string;
  posts?: DiscoveryPreviewPost[];
};

/** Sample a query against X without persisting events, cursors or runs. */
export async function previewDiscoveryQuery(input: {
  agentId: string;
  query: XSearchQuery;
  mission?: string;
  engagementCriteria?: string;
  maxPosts?: number;
  /** Optional unsaved filters from the Configuration form. */
  filters?: DiscoveryFilters;
}): Promise<DiscoveryPreviewResult> {
  const maxPosts = clampDiscoveryMaxPosts(input.maxPosts);
  const store = db();
  const [agent] = await store
    .select({ id: agents.id })
    .from(agents)
    .where(eq(agents.id, input.agentId));
  if (!agent) return { error: 'Agent not found.' };

  const [version] = await store
    .select({ config: configurations.config })
    .from(configurations)
    .where(activeConfiguration(input.agentId))
    .orderBy(desc(configurations.version))
    .limit(1);
  const parsed = version ? configSchema.safeParse(version.config) : null;
  const config = parsed?.success ? parsed.data : null;
  const filters = normalizeDiscoveryFilters(
    input.filters ?? config?.xDiscoveryFilters ?? undefined,
  );

  const live = createXSearchAdapter(resolveXBearerToken());
  const availability = live.availability();
  const usingFixture = !availability.available;
  const adapter = usingFixture ? createFixtureXSearchAdapter() : live;

  try {
    const now = new Date();
    const search = await adapter.searchRecent({
      ...xQueryRequest(input.query, filters, now),
      maxResults: Math.min(Math.max(maxPosts, 10), 100),
      maxPosts,
      maxPages: X_DISCOVERY_PAGES_PER_QUERY,
    });
    const capped = search.posts.slice(0, maxPosts).map((post) => ({
      ...post,
      raw: { ...post.raw, discoveryQueries: [input.query.query] },
    }));
    const authorIds = capped.flatMap((post) => (post.authorId ? [post.authorId] : []));
    const recentlyEngagedAuthorIds = filters.skipRecentlyEngagedAuthors
      ? await store.transaction((tx) =>
          loadRecentlyEngagedAuthorIds(
            tx,
            input.agentId,
            authorIds,
            filters.recentlyEngagedWithinHours,
          ),
        )
      : undefined;
    const filtered = applyDiscoveryFilters(capped, {
      filters,
      querySettings: [input.query],
      now,
      recentlyEngagedAuthorIds,
    });
    const criteria = {
      mission: input.mission ?? config?.mission,
      engagementCriteria: input.engagementCriteria ?? config?.engagementCriteria,
      hints: [input.query.query],
    };
    const { dropped } = prefilterDiscoveryPosts(filtered.kept, criteria);
    const posts = filtered.outcomes.map<DiscoveryPreviewPost>((outcome) => {
      const decision = outcome.decision.pass
        ? scoreDiscoveryRelevance(outcome.post.text, criteria)
        : { relevant: false, matchedTerms: [] as string[] };
      const snapshot = snapshotFromSearchPost(outcome.post);
      return {
        id: outcome.post.id,
        text: outcome.post.text,
        postType: snapshot.isReply ? 'reply' : snapshot.type,
        authorUsername: outcome.post.authorUsername,
        relevant: outcome.decision.pass && decision.relevant,
        matchedTerms: decision.matchedTerms,
        filterPass: outcome.decision.pass,
        filterReasons: outcome.decision.pass ? [] : outcome.decision.reasons,
      };
    });
    const filterDropped = filtered.rejected.length;
    const sourceNote = usingFixture
      ? `Fixture samples (${availability.available === false ? availability.reason : 'offline'}). `
      : '';
    return {
      message: `${sourceNote}Sampled ${posts.length} post${posts.length === 1 ? '' : 's'} without saving. ${filterDropped} filtered · ${dropped} failed relevance.`,
      posts,
    };
  } catch (error) {
    return {
      error: error instanceof Error ? error.message.slice(0, 300) : 'X preview search failed.',
    };
  }
}
