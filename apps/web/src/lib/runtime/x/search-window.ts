import { compareSnowflake } from '@/lib/runtime/x/fixture';
import type { XSearchQuery } from '@/lib/runtime/x/search-query';
import type { XSearchPost, XSearchResult } from '@/lib/runtime/x/types';

/** Only consume the newest range covered by every query. A capped query may
 * still match older posts from another page with different eligibility. */
export function mergeSearchWindow(
  results: { query: XSearchQuery; result: XSearchResult }[],
  highWater: string | null,
) {
  const merged = new Map<string, { post: XSearchPost; queries: Set<string> }>();
  let floor: string | undefined;
  for (const { query, result } of results) {
    const oldest = result.posts.reduce<string | undefined>(
      (id, post) => (!id || compareSnowflake(post.id, id) < 0 ? post.id : id),
      undefined,
    );
    if (result.hasMore) {
      if (!oldest)
        throw new Error('X returned an incomplete page without a continuation boundary.');
      if (!floor || compareSnowflake(oldest, floor) > 0) floor = oldest;
    }
    if (result.newestId && (!highWater || compareSnowflake(result.newestId, highWater) > 0))
      highWater = result.newestId;
    for (const post of result.posts) {
      const match = merged.get(post.id) ?? { post, queries: new Set<string>() };
      match.queries.add(query.query);
      merged.set(post.id, match);
    }
  }
  const posts = [...merged.values()]
    .filter(({ post }) => !floor || compareSnowflake(post.id, floor) >= 0)
    .sort((a, b) => compareSnowflake(b.post.id, a.post.id))
    .map(({ post, queries }) => ({
      ...post,
      raw: { ...post.raw, discoveryQueries: [...queries] },
    }));
  return { posts, highWater, untilId: floor };
}
