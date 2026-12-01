interface FeedPage {
  accountId: string;
  connectionId: string;
  posts: {
    id: string;
    text: string;
    authorId?: string;
    conversationId?: string;
    createdAt?: string;
    url: string;
    evidence: Record<string, unknown>;
  }[];
  nextCursor: string | null;
}

export type FeedProvider = (
  agentId: string,
  cursor: string | undefined,
  signal: AbortSignal,
) => Promise<FeedPage>;
