import { z } from 'zod';

import { db } from '@/lib/db';
import type { FeedProvider } from '@/lib/runtime/feeds/types';
import { mapXDiscoveryPage, setXDiscoveryFields } from '@/lib/runtime/x/live';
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
        lang: z.string().optional(),
        in_reply_to_user_id: z.string().optional(),
        referenced_tweets: z.array(z.object({ type: z.string(), id: z.string() })).optional(),
        public_metrics: z.record(z.string(), z.number()).optional(),
        entities: z.object({ urls: z.array(z.unknown()).optional() }).optional(),
        attachments: z.object({ media_keys: z.array(z.string()).optional() }).optional(),
      }),
    )
    .optional(),
  includes: z
    .object({
      users: z
        .array(
          z.object({
            id: z.string(),
            username: z.string().optional(),
            name: z.string().optional(),
            description: z.string().optional(),
            location: z.string().optional(),
            verified: z.boolean().optional(),
            created_at: z.string().optional(),
            public_metrics: z.record(z.string(), z.number()).optional(),
          }),
        )
        .optional(),
    })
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
  setXDiscoveryFields(url);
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
    posts: mapXDiscoveryPage(page).map(
      ({ id, text, authorId, conversationId, createdAt, raw }) => ({
        id,
        text,
        authorId,
        createdAt,
        conversationId,
        evidence: raw,
        url: `https://x.com/i/status/${id}`,
      }),
    ),
    nextCursor: page.meta.next_token ?? null,
  };
}
