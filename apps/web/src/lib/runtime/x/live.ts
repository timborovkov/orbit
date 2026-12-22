import { xFailure } from '@/lib/runtime/x/credits';
import { resolvePostType } from '@/lib/runtime/x/discovery-filters/snapshot';
import { compareSnowflake, snowflakeTime } from '@/lib/runtime/x/fixture';
import { postMedia } from '@/lib/runtime/x/post-media';
import { xRetryAt } from '@/lib/runtime/x/reply-provider';
import { resolveXBearerToken } from '@/lib/runtime/x/settings';
import { fetchXThreadContext, quotedOriginalContext } from '@/lib/runtime/x/thread-context';
import type {
  XAuthorPayload,
  XSearchAdapter,
  XSearchAvailability,
  XSearchPost,
  XSearchRequest,
  XSearchResult,
} from '@/lib/runtime/x/types';

const RECENT_SEARCH_URL = 'https://api.x.com/2/tweets/search/recent';

export class XSearchRequestError extends Error {
  readonly status: number;
  readonly retryAt?: Date;

  constructor(response: Response, detail: string) {
    super(xFailure(response.status, `X recent search failed (${response.status}): ${detail}`));
    this.status = response.status;
    this.retryAt = xRetryAt(response);
  }
}
/** Safety cap so a runaway next_token cannot loop forever. */
export const X_RECENT_SEARCH_MAX_PAGES = 5;

/** Fields needed for discovery filters without unused expansions. */
const X_DISCOVERY_TWEET_FIELDS =
  'created_at,author_id,conversation_id,public_metrics,lang,in_reply_to_user_id,referenced_tweets,entities,attachments';
const X_DISCOVERY_USER_FIELDS =
  'username,name,created_at,public_metrics,verified,description,location';

/** X bills each expanded author and media item on top of the post. */
export function setXDiscoveryFields(url: URL, include = { authors: true, media: true }) {
  url.searchParams.set('tweet.fields', X_DISCOVERY_TWEET_FIELDS);
  url.searchParams.set(
    'expansions',
    [
      include.authors && 'author_id',
      'referenced_tweets.id',
      include.media && 'attachments.media_keys',
    ]
      .filter(Boolean)
      .join(','),
  );
  if (include.media) url.searchParams.set('media.fields', 'type,url,alt_text');
  if (include.authors) url.searchParams.set('user.fields', X_DISCOVERY_USER_FIELDS);
}

const USERS_LOOKUP_URL = 'https://api.x.com/2/users';

/** Copy a looked-up author onto a post found without the author expansion. */
export function attachXAuthor(post: XSearchPost, author: UserPayload) {
  post.authorUsername = author.username;
  post.authorName = author.name;
  post.author = {
    description: author.description ?? null,
    location: author.location ?? null,
    verified: author.verified ?? null,
    followersCount: author.public_metrics?.followers_count ?? null,
    followingCount: author.public_metrics?.following_count ?? null,
    createdAt: author.created_at ?? null,
  };
  post.raw = { ...post.raw, __author: author };
}

interface TweetMetrics {
  like_count?: number;
  retweet_count?: number;
  reply_count?: number;
  quote_count?: number;
  impression_count?: number;
}

interface TweetPayload {
  id?: string;
  text?: string;
  author_id?: string;
  conversation_id?: string;
  created_at?: string;
  lang?: string;
  public_metrics?: TweetMetrics;
  in_reply_to_user_id?: string;
  referenced_tweets?: { type?: string; id?: string }[];
  entities?: { urls?: unknown[] };
  attachments?: { media_keys?: string[] };
}

type UserPayload = XAuthorPayload;

interface SearchResponse {
  data?: TweetPayload[];
  includes?: { users?: UserPayload[]; media?: unknown[]; tweets?: unknown[] };
  meta?: {
    newest_id?: string;
    oldest_id?: string;
    result_count?: number;
    next_token?: string;
  };
  title?: string;
  detail?: string;
  errors?: { message?: string }[];
}

function newestAmong(posts: XSearchPost[], fallback: string | null): string | null {
  return posts.reduce<string | null>(
    (max, post) => (!max || compareSnowflake(post.id, max) > 0 ? post.id : max),
    fallback,
  );
}

export function mapXDiscoveryPage(body: SearchResponse): XSearchPost[] {
  const users = new Map(
    (body.includes?.users ?? [])
      .filter((user): user is UserPayload & { id: string } => Boolean(user.id))
      .map((user) => [user.id, user]),
  );
  return (body.data ?? [])
    .filter((tweet): tweet is TweetPayload & { id: string; text: string } =>
      Boolean(tweet.id && tweet.text),
    )
    .map((tweet) => {
      const author = tweet.author_id ? users.get(tweet.author_id) : undefined;
      const metrics = tweet.public_metrics;
      const quote = quotedOriginalContext(tweet.referenced_tweets, body.includes?.tweets);
      return {
        id: tweet.id,
        text: tweet.text,
        conversationId: tweet.conversation_id,
        authorId: tweet.author_id,
        authorUsername: author?.username,
        authorName: author?.name,
        createdAt: tweet.created_at,
        lang: tweet.lang,
        postType: resolvePostType({
          referenced_tweets: tweet.referenced_tweets,
          in_reply_to_user_id: tweet.in_reply_to_user_id,
        }),
        hasLinks: Boolean(tweet.entities?.urls?.length) || /https?:\/\/\S+/i.test(tweet.text),
        hasMedia: Boolean(tweet.attachments?.media_keys?.length),
        metrics: metrics
          ? {
              likeCount: metrics.like_count ?? null,
              repostCount: metrics.retweet_count ?? null,
              replyCount: metrics.reply_count ?? null,
              quoteCount: metrics.quote_count ?? null,
              impressionCount: metrics.impression_count ?? null,
            }
          : undefined,
        author: author
          ? {
              description: author.description ?? null,
              location: author.location ?? null,
              verified: author.verified ?? null,
              followersCount: author.public_metrics?.followers_count ?? null,
              followingCount: author.public_metrics?.following_count ?? null,
              createdAt: author.created_at ?? null,
            }
          : undefined,
        // Embed author so persisted payloads can rebuild filter snapshots.
        raw: {
          ...tweet,
          mediaContext: postMedia(tweet, body.includes?.media),
          ...(quote ? { discoveryThread: quote } : {}),
          ...(author ? { __author: author } : {}),
        },
      };
    });
}

/**
 * X API v2 recent-search adapter. Without X_BEARER_TOKEN, availability reports
 * unavailable and searchRecent throws a clear error — callers must check first.
 * Walks `meta.next_token` pages before returning so since_id does not skip older matches.
 */
export function createLiveXSearchAdapter(
  token: string | undefined = resolveXBearerToken(),
  fetchImpl: typeof fetch = fetch,
): XSearchAdapter {
  const bearer = token?.trim() ? token.trim() : undefined;
  return {
    name: 'x-api',
    availability(): XSearchAvailability {
      if (!bearer) {
        return {
          available: false,
          reason: 'X_BEARER_TOKEN is not set. X discovery polling is unavailable.',
        };
      }
      return { available: true };
    },
    async lookupUsers(ids, signal) {
      if (!bearer) throw new Error('X discovery bearer token is unavailable.');
      // X accepts up to 100 ids per lookup; discovery selects at most 50 posts.
      const batches = Array.from({ length: Math.ceil(ids.length / 100) }, (_, index) =>
        ids.slice(index * 100, index * 100 + 100),
      );
      const pages = await Promise.all(
        batches.map(async (batch) => {
          const url = new URL(USERS_LOOKUP_URL);
          url.searchParams.set('ids', batch.join(','));
          url.searchParams.set('user.fields', X_DISCOVERY_USER_FIELDS);
          const response = await fetchImpl(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${bearer}`, Accept: 'application/json' },
            signal,
          });
          if (!response.ok)
            throw new Error(
              xFailure(response.status, `X user lookup failed (${response.status}).`),
            );
          return ((await response.json()) as { data?: UserPayload[] }).data ?? [];
        }),
      );
      return new Map(pages.flat().flatMap((user) => (user.id ? [[user.id, user] as const] : [])));
    },
    async threadContext(post, signal, onReads) {
      if (!bearer) throw new Error('X discovery bearer token is unavailable.');
      return fetchXThreadContext(post, bearer, fetchImpl, signal, onReads);
    },
    async searchRecent(request: XSearchRequest): Promise<XSearchResult> {
      if (!bearer) {
        throw new Error('X_BEARER_TOKEN is not set. X discovery polling is unavailable.');
      }
      const expression = request.query.trim();
      // The descending window may have passed a shorter query's age horizon.
      // X rejects a request whose upper ID predates its start time.
      if (request.untilId && request.startTime) {
        if (snowflakeTime(request.untilId) < Date.parse(request.startTime))
          return { posts: [], newestId: request.sinceId ?? null };
      }
      // X bills every post it returns. A cursor older than the age horizon would
      // buy posts the filters then reject, so the horizon bounds the search.
      const sinceId =
        request.sinceId &&
        (!request.startTime || snowflakeTime(request.sinceId) >= Date.parse(request.startTime))
          ? request.sinceId
          : undefined;
      const operator =
        request.postType === 'reply'
          ? 'is:reply'
          : request.postType === 'original'
            ? '-is:reply -is:retweet -is:quote'
            : '';
      // A full-length expression can still be checked locally.
      const combined = `(${expression}) ${operator}`;
      const query = operator && combined.length <= 512 ? combined : expression;
      if (!query) return { posts: [], newestId: request.sinceId ?? null };

      const maxResults = Math.min(Math.max(request.maxResults ?? 10, 10), 100);
      const maxPages = Math.min(
        Math.max(Math.floor(request.maxPages ?? X_RECENT_SEARCH_MAX_PAGES), 1),
        X_RECENT_SEARCH_MAX_PAGES,
      );
      const maxPosts = request.maxPosts && request.maxPosts > 0 ? request.maxPosts : undefined;

      let reads = 0;
      const fetchPages = async (
        paginationToken: string | undefined,
        pages: number,
        collected: XSearchPost[],
        newestId: string | null,
      ): Promise<XSearchResult> => {
        request.signal?.throwIfAborted();
        const url = new URL(RECENT_SEARCH_URL);
        url.searchParams.set('query', query);
        url.searchParams.set('sort_order', 'recency');
        url.searchParams.set('max_results', String(maxResults));
        setXDiscoveryFields(url, {
          authors: request.includeAuthors !== false,
          media: request.includeMedia !== false,
        });
        if (sinceId) url.searchParams.set('since_id', sinceId);
        else if (request.startTime) url.searchParams.set('start_time', request.startTime);
        if (request.untilId) url.searchParams.set('until_id', request.untilId);
        if (paginationToken) url.searchParams.set('pagination_token', paginationToken);

        const response = await fetchImpl(url, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${bearer}`,
            Accept: 'application/json',
          },
          signal: request.signal,
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => ({}))) as SearchResponse;
          const fromErrors = body.errors
            ?.map((error) => error.message)
            .filter(Boolean)
            .join('; ');
          const detail = body.detail ?? body.title ?? fromErrors ?? response.statusText;
          throw new XSearchRequestError(response, detail);
        }
        const body = (await response.json()) as SearchResponse;
        const pagePosts = mapXDiscoveryPage(body);
        reads +=
          (body.data?.length ?? 0) +
          (body.includes?.users?.length ?? 0) +
          (body.includes?.tweets?.length ?? 0) +
          (body.includes?.media?.length ?? 0);
        if (
          (body.errors?.length && !body.data?.length) ||
          pagePosts.length !== (body.data?.length ?? 0)
        ) {
          throw new Error('X returned an incomplete search response.');
        }
        const nextCollected = [...collected, ...pagePosts];
        let nextNewest = newestId;
        if (body.meta?.newest_id) {
          if (!nextNewest || compareSnowflake(body.meta.newest_id, nextNewest) > 0) {
            nextNewest = body.meta.newest_id;
          }
        }
        const nextToken = body.meta?.next_token;
        const limitReached = maxPosts !== undefined && nextCollected.length >= maxPosts;
        if (nextToken && !limitReached && pages + 1 < maxPages) {
          return fetchPages(nextToken, pages + 1, nextCollected, nextNewest);
        }
        return { posts: nextCollected, newestId: nextNewest, hasMore: Boolean(nextToken) };
      };

      const {
        posts: collected,
        newestId,
        hasMore,
      } = await fetchPages(undefined, 0, [], request.sinceId ?? null);
      // Dedupe by id across pages (provider may overlap near boundaries).
      const unique = new Map<string, XSearchPost>();
      for (const post of collected) unique.set(post.id, post);
      const deduped = [...unique.values()].sort((a, b) => compareSnowflake(a.id, b.id));
      return {
        posts: deduped,
        hasMore,
        reads,
        newestId: newestAmong(deduped, newestId),
      };
    },
  };
}
