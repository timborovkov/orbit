export interface ObservedPost {
  id: string;
  text: string;
  authorId?: string;
  references?: { type: string; postId: string; authorId: string; username?: string }[];
}
interface FeedPage {
  accountId: string;
  connectionId: string;
  posts: (ObservedPost & {
    authorUsername?: string;
    conversationId?: string;
    createdAt?: string;
    url: string;
    evidence: Record<string, unknown>;
  })[];
  nextCursor: string | null;
}

export type FeedProvider = (
  agentId: string,
  cursor: string | undefined,
  signal: AbortSignal,
) => Promise<FeedPage>;
