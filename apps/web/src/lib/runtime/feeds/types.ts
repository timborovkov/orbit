export interface FeedPage {
  posts: { id: string; text: string; authorId?: string; url: string }[];
  nextCursor: string | null;
}

export type FeedProvider = (
  agentId: string,
  cursor: string | undefined,
  signal: AbortSignal,
) => Promise<FeedPage>;
