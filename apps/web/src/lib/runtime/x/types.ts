import type { XThreadContext } from '@/lib/runtime/x/thread-context';

/** Author fields as X returns them from user lookup and expansions. */
export interface XAuthorPayload {
  id?: string;
  username?: string;
  name?: string;
  created_at?: string;
  description?: string;
  location?: string;
  verified?: boolean;
  public_metrics?: { followers_count?: number; following_count?: number };
}
/** Normalized X (Twitter) post from recent search. */
export interface XSearchPost {
  id: string;
  text: string;
  conversationId?: string;
  authorId?: string;
  authorUsername?: string;
  authorName?: string;
  createdAt?: string;
  lang?: string;
  postType?: 'original' | 'reply' | 'quote' | 'retweet';
  hasLinks?: boolean;
  hasMedia?: boolean;
  metrics?: {
    likeCount?: number | null;
    repostCount?: number | null;
    replyCount?: number | null;
    quoteCount?: number | null;
    impressionCount?: number | null;
  };
  author?: {
    description?: string | null;
    location?: string | null;
    verified?: boolean | null;
    followersCount?: number | null;
    followingCount?: number | null;
    createdAt?: string | null;
  };
  /** Raw provider payload retained for audit / replay. */
  raw: Record<string, unknown>;
}

export interface XSearchRequest {
  query: string;
  sinceId?: string | null;
  startTime?: string;
  untilId?: string;
  postType?: 'original' | 'reply' | 'both';
  maxResults?: number;
  /** Stop walking pages once this many posts are collected. */
  maxPosts?: number;
  /** Upper bound on provider requests for this search (live adapter default: 5). */
  maxPages?: number;
  /** Expand authors in the search. X bills each one; default true. */
  includeAuthors?: boolean;
  /** Expand attached media in the search. X bills each item; default true. */
  includeMedia?: boolean;
  signal?: AbortSignal;
}

export type XSearchAvailability = { available: true } | { available: false; reason: string };

export interface XSearchResult {
  posts: XSearchPost[];
  /**
   * Newest provider id across the full result set (all pages).
   * Callers advance since_id only after every page has been consumed.
   */
  newestId: string | null;
  hasMore?: boolean;
  /** Posts, authors and media the provider returned across all pages. */
  reads?: number;
}

/**
 * Authorized X recent-search adapter. Fixture and live API share this surface.
 * When unavailable, callers record status and skip the network — never throw for
 * a missing token.
 */
export interface XSearchAdapter {
  readonly name: 'fixture' | 'x-api';
  availability(): XSearchAvailability;
  threadContext?(
    post: XSearchPost,
    signal?: AbortSignal,
    onReads?: (count: number) => void,
  ): Promise<XThreadContext>;
  /** Look up authors by id, for posts searched without the author expansion. */
  lookupUsers?(ids: string[], signal?: AbortSignal): Promise<Map<string, XAuthorPayload>>;
  searchRecent(request: XSearchRequest): Promise<XSearchResult>;
}

export const X_PROVIDER = 'x' as const;
export const X_DISCOVERY_POLL_JOB = 'x.discovery.poll';
export const X_DISCOVERY_ACTOR = 'system:x-discovery';
/** Default shadow poll cadence. Tests inject a shorter interval. */
export const X_DISCOVERY_POLL_INTERVAL_MS = 5 * 60 * 1000;

export const X_ENGAGEMENT_JOB = 'x.engagement.read';
export const X_OWN_REPLIES_JOB = 'x.own-replies.poll';
export const X_MENTIONS_JOB = 'x.mentions.poll';
export const X_PUBLICATION_JOB = 'x.publication.opportunity';
