import { xFailure } from '@/lib/runtime/x/credits';
import { postMedia } from '@/lib/runtime/x/post-media';
import { xRetryAt } from '@/lib/runtime/x/reply-provider';
import { compareSnowflake, snowflakeTime } from '@/lib/runtime/x/snowflake';
import { quotedOriginalContext } from '@/lib/runtime/x/thread-context';
import type { XAuthorPayload, XSearchPost } from '@/lib/runtime/x/types';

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
const X_POST_FIELDS =
  'created_at,author_id,conversation_id,public_metrics,lang,in_reply_to_user_id,referenced_tweets,entities,attachments';
export const X_USER_FIELDS =
  'username,name,created_at,public_metrics,verified,description,location';

/** X bills each expanded author and media item on top of the post. */
export function setXPostFields(url: URL, include = { authors: true, media: true }) {
  url.searchParams.set('tweet.fields', X_POST_FIELDS);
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
  if (include.authors) url.searchParams.set('user.fields', X_USER_FIELDS);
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
  includes?: {
    users?: UserPayload[];
    media?: unknown[];
    tweets?: { id?: string; author_id?: string }[];
  };
  meta?: { next_token?: string };
  title?: string;
  detail?: string;
  errors?: { message?: string }[];
}

function resolvePostType(tweet: TweetPayload): XSearchPost['postType'] {
  const types = tweet.referenced_tweets?.map(({ type }) => type) ?? [];
  if (types.includes('retweeted')) return 'retweet';
  if (types.includes('quoted')) return 'quote';
  return tweet.in_reply_to_user_id || types.includes('replied_to') ? 'reply' : 'original';
}

export function mapXPage(body: SearchResponse): XSearchPost[] {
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
      const quotedId = tweet.referenced_tweets?.find(({ type }) => type === 'quoted')?.id;
      const quoted = body.includes?.tweets?.find(({ id }) => id && id === quotedId);
      return {
        id: tweet.id,
        text: tweet.text,
        conversationId: tweet.conversation_id,
        authorId: tweet.author_id,
        authorUsername: author?.username,
        authorName: author?.name,
        createdAt: tweet.created_at,
        lang: tweet.lang,
        postType: resolvePostType(tweet),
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
        raw: {
          ...tweet,
          mediaContext: postMedia(tweet, body.includes?.media),
          ...(quote ? { discoveryThread: quote } : {}),
          quotedAuthorId: quoted?.author_id,
          ...(author ? { __author: author } : {}),
        },
      };
    });
}

export interface XRecentSearch {
  query: string;
  sinceId?: string | null;
  untilId?: string;
  startTime: string;
  maxResults: number;
}

/** One page of recent posts, the newest first. X bills every post and author in it. */
export async function searchRecentXPosts(
  { query, sinceId, untilId, startTime, maxResults }: XRecentSearch,
  { token, fetch: request, signal }: { token: string; fetch: typeof fetch; signal: AbortSignal },
): Promise<{ posts: XSearchPost[]; hasMore: boolean }> {
  const horizon = Date.parse(startTime);
  // X rejects a request whose upper id predates its start time.
  if (untilId && snowflakeTime(untilId) < horizon) return { posts: [], hasMore: false };
  const url = new URL(RECENT_SEARCH_URL);
  url.searchParams.set('query', query);
  url.searchParams.set('sort_order', 'recency');
  url.searchParams.set('max_results', String(maxResults));
  setXPostFields(url, { authors: true, media: false });
  // A cursor older than the horizon would buy posts that nobody asked for.
  if (sinceId && snowflakeTime(sinceId) >= horizon) url.searchParams.set('since_id', sinceId);
  else url.searchParams.set('start_time', startTime);
  if (untilId) url.searchParams.set('until_id', untilId);
  const response = await request(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal,
  });
  if (!response.ok) {
    const { detail, title, errors } = (await response.json().catch(() => ({}))) as SearchResponse;
    const messages = errors?.flatMap(({ message }) => message ?? []).join('; ');
    throw new XSearchRequestError(response, detail ?? title ?? (messages || response.statusText));
  }
  const body = (await response.json()) as SearchResponse;
  const posts = mapXPage(body);
  if ((body.errors?.length && !posts.length) || posts.length !== (body.data?.length ?? 0))
    throw new Error('X returned an incomplete search response.');
  return {
    posts: posts.sort((a, b) => compareSnowflake(b.id, a.id)),
    hasMore: Boolean(body.meta?.next_token),
  };
}
