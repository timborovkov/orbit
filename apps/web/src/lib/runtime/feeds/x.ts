import { z } from 'zod';

import { db } from '@/lib/db';
import type { FeedProvider } from '@/lib/runtime/feeds/types';
import { getXUserToken } from '@/lib/runtime/x/oauth';

const pageSchema = z.object({
  data: z
    .array(
      z.object({
        id: z.string().regex(/^\d+$/),
        text: z.string(),
        created_at: z.iso.datetime().optional(),
        conversation_id: z.string().optional(),
        author_id: z.string().optional(),
      }),
    )
    .optional(),
  meta: z.object({ result_count: z.number(), next_token: z.string().optional() }),
});

export const readXFeed: FeedProvider = async (agentId, cursor, signal) => {
  const credential = await db().transaction((tx) => getXUserToken(tx, agentId));
  if (!credential.token) throw new Error('Connect or reconnect the agent’s X account.');
  return {
    ...(await fetchXFeedPage(credential.connection.userId, credential.token, cursor, signal)),
    accountId: credential.connection.userId,
    connectionId: credential.connection.connectionId,
  };
};

export async function fetchXFeedPage(
  userId: string,
  token: string,
  cursor: string | undefined,
  signal: AbortSignal,
  request: (url: URL, init: RequestInit) => Promise<Response> = fetch,
) {
  const id = z.string().regex(/^\d+$/).parse(userId);
  const url = new URL(`https://api.x.com/2/users/${id}/timelines/reverse_chronological`);
  url.searchParams.set('max_results', '20');
  url.searchParams.set('tweet.fields', 'author_id,conversation_id,created_at');
  if (cursor) url.searchParams.set('pagination_token', cursor);
  const response = await request(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  });
  if (!response.ok) throw new Error('X home timeline unavailable.');
  const page = pageSchema.parse(await response.json());
  if ((page.data?.length ?? 0) !== page.meta.result_count)
    throw new Error('Incomplete timeline response.');
  return {
    posts: (page.data ?? []).map(({ id, text, author_id, conversation_id, created_at }) => ({
      id,
      text,
      authorId: author_id,
      ...(created_at && { createdAt: created_at }),
      ...(conversation_id && { conversationId: conversation_id }),
      url: `https://x.com/i/status/${id}`,
    })),
    nextCursor: page.meta.next_token ?? null,
  };
}
