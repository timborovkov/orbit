/**
 * Operator-facing cost hints for X discovery polling.
 * X recent-search pricing is not billed through Orbit; this estimates request volume only.
 */

export const X_DISCOVERY_DEFAULT_MAX_POSTS = 10;
const X_DISCOVERY_MAX_POSTS_HARD_CAP = 50;
/** Discovery polls fetch one page per query; the live adapter enforces this bound. */
export const X_DISCOVERY_PAGES_PER_QUERY = 1;

export function clampDiscoveryMaxPosts(value: number | undefined | null): number {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return X_DISCOVERY_DEFAULT_MAX_POSTS;
  }
  return Math.max(1, Math.min(Math.floor(value), X_DISCOVERY_MAX_POSTS_HARD_CAP));
}

/** Upper bound on X recent-search HTTP requests for one poll. */
export function estimateDiscoverySearchRequests(options: { queryCount: number }): number {
  const queries = Math.max(0, Math.floor(options.queryCount));
  return queries * X_DISCOVERY_PAGES_PER_QUERY;
}

/** Short hint shown next to Discovery settings. */
export function discoveryCostHint(options: {
  queryCount: number;
  maxPostsPerPoll: number;
  paused: boolean;
}): string {
  if (options.paused) {
    return 'Searching is off, so it costs nothing.';
  }
  if (options.queryCount <= 0) {
    return 'Add a search and turn this on to start looking.';
  }
  const requests = estimateDiscoverySearchRequests({ queryCount: options.queryCount });
  const posts = clampDiscoveryMaxPosts(options.maxPostsPerPoll);
  return `Each time uses ${requests} X ${requests === 1 ? 'search' : 'searches'} and reads up to ${posts} ${posts === 1 ? 'post' : 'posts'}. Reading and answering them counts towards the daily limits.`;
}
