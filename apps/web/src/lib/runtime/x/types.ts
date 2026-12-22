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

export const X_PROVIDER = 'x' as const;
/** Posts in which someone addressed the connected account. */
export const X_ARRIVAL_KINDS = ['mention', 'own-post-reply', 'own-post-quote'] as const;
/** Reading X. It needs no grant of its own, only one that has a use for it. */
export const X_READ = 'x.read';
export const X_READ_USES = [
  'social.feed',
  'x.reply',
  'x.engage',
  'x.post',
  'x.follow',
  'x.unfollow',
] as const;
export const X_FOLLOWING_JOB = 'x.following.sync';
export const X_DISCOVERY_ACTOR = 'system:x-discovery';
export const X_OWN_REPLIES_JOB = 'x.own-replies.poll';
export const X_MENTIONS_JOB = 'x.mentions.poll';
export const X_PUBLICATION_JOB = 'x.publication.opportunity';
