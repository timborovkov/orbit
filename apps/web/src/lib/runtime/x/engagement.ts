import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import type { JobRecord } from '@/lib/queue/types';
import { enqueueChannelEvent, persistChannelEvent } from '@/lib/runtime/channels/ingest';
import { compareSnowflake } from '@/lib/runtime/x/fixture';
import { loadConfirmedXParents } from '@/lib/runtime/x/mention-context';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { availableXReplyWork } from '@/lib/runtime/x/own-replies';
import { postMedia } from '@/lib/runtime/x/post-media';
import { xPostId } from '@/lib/runtime/x/reply-input';
import { xRetryAt } from '@/lib/runtime/x/reply-provider';
import { jobs, xReplyCredentials } from '@/lib/schema';

const input = z.object({
  postId: xPostId,
  feed: z.enum(['quote_tweets', 'retweeted_by']),
  page: z.string().max(2048).optional(),
});
const page = z.object({
  data: z.array(z.unknown()).optional(),
  includes: z.object({ media: z.array(z.unknown()).optional() }).optional(),
  meta: z.object({ next_token: z.string().max(2048).optional() }),
  errors: z.array(z.unknown()).optional(),
});
const quote = z.object({
  id: xPostId,
  author_id: xPostId,
  conversation_id: xPostId,
  text: z.string().min(1).max(16000),
  created_at: z.iso.datetime({ offset: true }),
  attachments: z.object({ media_keys: z.array(z.string()).optional() }).optional(),
  entities: z.object({ urls: z.array(z.unknown()).optional() }).optional(),
  referenced_tweets: z.array(z.object({ id: xPostId, type: z.string() })),
});
const actor = z.object({ id: xPostId, username: z.string().max(40) });
export async function processXEngagement(job: JobRecord, signal: AbortSignal, fetchImpl = fetch) {
  const request = input.parse(job.payload);
  const credential = await db().transaction(async (tx) => {
    const work = await availableXReplyWork(tx, job);
    if (!work?.monitorEngagement) return;
    return getXUserToken(tx, work.agent.id);
  });
  if (!credential?.token) {
    if (credential?.retryable)
      return { deferUntil: credential.retryAt ?? new Date(Date.now() + 60000) };
    return;
  }
  const quotes = request.feed === 'quote_tweets';
  const url = new URL('https://api.x.com/2/tweets/' + request.postId + '/' + request.feed);
  if (quotes) {
    url.searchParams.set(
      'tweet.fields',
      'author_id,conversation_id,created_at,referenced_tweets,attachments,entities',
    );
    url.searchParams.set('expansions', 'attachments.media_keys');
    url.searchParams.set('media.fields', 'type,url,alt_text');
  }
  url.searchParams.set('max_results', '100');
  if (request.page) url.searchParams.set('pagination_token', request.page);
  const response = await fetchImpl(url, {
    headers: { Authorization: 'Bearer ' + credential.token },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
  });
  if (response.status === 429)
    return { deferUntil: xRetryAt(response) ?? new Date(Date.now() + 900000) };
  if (response.ok || response.status === 401 || response.status === 403) {
    const access = response.ok ? 'Verified' : 'Access denied';
    await db()
      .update(xReplyCredentials)
      .set({
        engagementAccess: sql`${xReplyCredentials.engagementAccess} || jsonb_build_object(${request.feed}::text,${access}::text)`,
      })
      .where(
        and(
          eq(xReplyCredentials.agentId, credential.connection.agentId),
          eq(xReplyCredentials.connectionId, credential.connection.connectionId),
        ),
      );
  }
  if ([401, 403, 404].includes(response.status)) return;
  if (!response.ok) throw new Error('X engagement lookup failed (HTTP ' + response.status + ').');
  const result = page.parse(await response.json());
  if (result.errors?.length && !result.data) throw new Error('X engagement lookup incomplete.');
  return db().transaction(async (tx) => {
    const work = await availableXReplyWork(tx, job);
    if (!work?.monitorEngagement) return;
    const [original] = await loadConfirmedXParents(tx, work.agent.id, work.connection.userId, [
      request.postId,
    ]);
    if (!original) return;
    if (quotes) {
      const posts = (result.data ?? [])
        .map((row) => quote.parse(row))
        .sort((a, b) => compareSnowflake(a.id, b.id));
      // Admission reads the previous response, so each quote must see the preceding write.
      const ingestQuote = async (post: z.infer<typeof quote>) => {
        if (
          post.author_id === work.connection.userId ||
          !post.referenced_tweets.some((ref) => ref.type === 'quoted' && ref.id === request.postId)
        )
          return;
        await enqueueChannelEvent(
          tx,
          {
            agentId: work.agent.id,
            channel: 'x',
            accountId: work.connection.userId,
            externalId: post.id,
            authorId: post.author_id,
            recipients: ['x:' + post.author_id],
            threadId: post.conversation_id,
            text: post.text,
            occurredAt: new Date(post.created_at),
            payload: {
              connectionId: work.connection.connectionId,
              kind: 'own-post-quote',
              mediaContext: postMedia(post, result.includes?.media),
              discoveryThread: {
                notes: [],
                posts: [
                  {
                    id: request.postId,
                    role: 'Quoted original',
                    author: work.connection.userId,
                    text: original.text.slice(0, 1000),
                  },
                ],
              },
            },
          },
          work.configurationId,
        );
      };
      await posts.reduce(
        (previous, post) => previous.then(() => ingestQuote(post)),
        Promise.resolve(),
      );
    } else {
      await Promise.all(
        (result.data ?? []).map(async (row) => {
          const user = actor.parse(row);
          if (user.id === work.connection.userId) return;
          await persistChannelEvent(tx, {
            agentId: work.agent.id,
            provider: 'x',
            accountId: work.connection.userId,
            providerEventId: 'repost:' + request.postId + ':' + user.id,
            authorId: user.id,
            authorUsername: user.username,
            threadId: request.postId,
            text: 'Reposted this publication.',
            payload: { kind: 'own-post-repost', postId: request.postId },
          });
        }),
      );
    }
    if (result.meta.next_token && result.meta.next_token !== request.page) {
      await tx
        .update(jobs)
        .set({ payload: { ...job.payload, page: result.meta.next_token } })
        .where(eq(jobs.id, job.id));
      return { deferUntil: new Date() };
    }
  });
}
