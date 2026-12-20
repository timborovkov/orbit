import type {
  XSearchAdapter,
  XSearchPost,
  XSearchRequest,
  XSearchResult,
} from '@/lib/runtime/x/types';

const FIXTURE_LOADED_AT = Date.now();

/** Fixture timestamps are relative to load time so default max-age filters keep passing. */
function fixtureCreatedAt(minutesAgo: number): string {
  return new Date(FIXTURE_LOADED_AT - minutesAgo * 60_000).toISOString();
}

function fixturePost(
  post: Omit<XSearchPost, 'createdAt' | 'lang' | 'raw'> & { raw: Record<string, unknown> },
  minutesAgo: number,
): XSearchPost {
  const createdAt = fixtureCreatedAt(minutesAgo);
  return {
    ...post,
    createdAt,
    lang: 'en',
    raw: { ...post.raw, created_at: createdAt, lang: 'en' },
  };
}

/** Deterministic fixture posts used by unit/integration tests and local demos. */
export const FIXTURE_X_POSTS: XSearchPost[] = [
  fixturePost(
    {
      id: '1001',
      text: 'Looking for a work-history product that helps teams see what changed and why. Any recommendations?',
      authorId: 'u-100',
      authorUsername: 'ops_lead',
      raw: { id: '1001', text: 'Looking for a work-history product…', fixture: true },
    },
    30,
  ),
  fixturePost(
    {
      id: '1002',
      text: 'We need better audit trails across our delivery tools. What are people using for timeline-style history?',
      authorId: 'u-101',
      authorUsername: 'eng_manager',
      raw: { id: '1002', text: 'We need better audit trails…', fixture: true },
    },
    20,
  ),
  fixturePost(
    {
      id: '1003',
      text: 'Random lunch spam — ignore me.',
      authorId: 'u-102',
      authorUsername: 'noise_bot',
      raw: { id: '1003', text: 'Random lunch spam…', fixture: true },
    },
    10,
  ),
];

/** A single post addressed to the demo replying account. */
export const FIXTURE_X_REPLY_POST: XSearchPost = fixturePost(
  {
    id: '1001',
    text: '@orbit_fixture Looking for a work-history product. Could you tell me about yours?',
    authorId: '12001',
    authorUsername: 'ops_lead',
    raw: { id: '1001', fixture: true },
  },
  5,
);

function newestAmong(posts: XSearchPost[], fallback: string | null): string | null {
  if (posts.length === 0) return fallback;
  return posts.reduce(
    (max, post) => (compareSnowflake(post.id, max) > 0 ? post.id : max),
    posts[0].id,
  );
}

/**
 * In-memory X recent-search adapter. Honours since_id so repeated polls and
 * restarts can be proven without network access.
 */
export function createFixtureXSearchAdapter(
  posts: XSearchPost[] = FIXTURE_X_POSTS.map((post) => {
    const createdAt = new Date(
      Date.now() - (FIXTURE_LOADED_AT - Date.parse(post.createdAt!)),
    ).toISOString();
    return { ...post, createdAt, raw: { ...post.raw, created_at: createdAt } };
  }),
): XSearchAdapter {
  const ordered = [...posts].sort((a, b) => compareSnowflake(a.id, b.id));
  return {
    name: 'fixture',
    availability: () => ({ available: true }),
    lookupUsers(ids, signal) {
      signal?.throwIfAborted();
      const wanted = new Set(ids);
      return Promise.resolve(
        new Map(
          ordered.flatMap((post) =>
            post.authorId && wanted.has(post.authorId) && post.authorUsername
              ? [
                  [
                    post.authorId,
                    { id: post.authorId, username: post.authorUsername, name: post.authorName },
                  ],
                ]
              : [],
          ),
        ),
      );
    },
    searchRecent(request: XSearchRequest): Promise<XSearchResult> {
      request.signal?.throwIfAborted();
      const query = request.query.trim().toLowerCase();
      const matched = ordered.filter((post) => {
        if (request.sinceId && compareSnowflake(post.id, request.sinceId) <= 0) return false;
        if (request.untilId && compareSnowflake(post.id, request.untilId) >= 0) return false;
        if (!query) return true;
        return post.text.toLowerCase().includes(query) || query === '*';
      });
      const limited = matched.slice(-(request.maxResults ?? 10));
      return Promise.resolve({
        // Like X without the author expansion: only the author id comes back.
        posts:
          request.includeAuthors === false
            ? limited.map(({ authorUsername: _u, authorName: _n, author: _a, ...post }) => post)
            : limited,
        hasMore: limited.length < matched.length,
        newestId: newestAmong(limited, request.sinceId ?? null),
      });
    },
  };
}

/** Compare X snowflake ids as decimal strings without Number precision loss. */
export function compareSnowflake(a: string, b: string): number {
  const left = a.replace(/^0+/, '') || '0';
  const right = b.replace(/^0+/, '') || '0';
  if (left.length !== right.length) return left.length < right.length ? -1 : 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Creation time in epoch milliseconds encoded in an X snowflake id. */
export function snowflakeTime(id: string): number {
  return 1288834974657 + Number(BigInt(id) >> BigInt(22));
}
