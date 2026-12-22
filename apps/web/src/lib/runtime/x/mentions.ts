import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import { inOrder } from '@/lib/in-order';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import type { JobRecord } from '@/lib/queue/types';
import { arrivalWindowMs, deliverWaitingXArrivals, recordXArrival } from '@/lib/runtime/x/arrivals';
import { X_OUT_OF_CREDITS } from '@/lib/runtime/x/credits';
import { loadConfirmedXParents } from '@/lib/runtime/x/mention-context';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { postMedia } from '@/lib/runtime/x/post-media';
import { xReader, XReadLimitError } from '@/lib/runtime/x/reads';
import { xPostId } from '@/lib/runtime/x/reply-input';
import { xRetryAt } from '@/lib/runtime/x/reply-provider';
import { compareSnowflake } from '@/lib/runtime/x/snowflake';
import { quotedOriginalContext, xThreadPost } from '@/lib/runtime/x/thread-context';
import { lockXWork, recordXPoll, xReadLimitResult } from '@/lib/runtime/x/work';
import { xReplyCredentials } from '@/lib/schema';

const mentionInterval = 15 * 60_000;

const mentionPage = z.object({
  data: z
    .array(
      z.object({
        id: xPostId,
        text: z.string().trim().min(1).max(16000),
        author_id: xPostId,
        conversation_id: xPostId,
        created_at: z.iso.datetime({ offset: true }),
        attachments: z.object({ media_keys: z.array(z.string()).optional() }).optional(),
        in_reply_to_user_id: xPostId.optional(),
        referenced_tweets: z.array(z.object({ id: xPostId, type: z.string() })).optional(),
        entities: z
          .object({
            urls: z.array(z.unknown()).optional(),
            mentions: z.array(z.object({ id: xPostId.optional() })).optional(),
          })
          .optional(),
      }),
    )
    .max(10)
    .default([]),
  includes: z
    .object({
      media: z.array(z.unknown()).optional(),
      tweets: z.array(xThreadPost).optional(),
      users: z.array(
        z.object({
          id: xPostId,
          username: z.string().regex(/^[a-z0-9_]{1,15}$/i),
          name: z.string().max(500),
          protected: z.boolean(),
        }),
      ),
    })
    .optional(),
  meta: z.object({ next_token: z.string().max(2048).optional() }),
});

function mentionPollFailure(response: Response | null) {
  if (!response) return 'X did not respond. Orbit will retry.';
  if (response.ok)
    return 'X returned an invalid mentions response. Orbit will retry without advancing the cursor.';
  if (response.status === 402) return X_OUT_OF_CREDITS;
  if (response.status === 401) return 'X declined authorization. Reconnect the account.';
  if (response.status === 403)
    return 'X denied mention access. Check app permissions and API access.';
  if (response.status === 429) return 'X rate-limited mentions. Orbit will retry.';
  return 'X mention polling failed. Check app access if this continues.';
}

type MentionPage = z.infer<typeof mentionPage>;

function mentionParent(
  page: MentionPage,
  post: MentionPage['data'][number],
  confirmed: Map<string | null, string>,
  accountName: string,
  replyTo: string | undefined,
) {
  for (const id of [replyTo, post.conversation_id]) {
    if (!id || id === post.id) continue;
    const text = confirmed.get(id);
    if (text) return { id, author: accountName, text: text.slice(0, 1000) };
    const parent = page.includes?.tweets?.find(
      (item) =>
        item.id === id &&
        item.conversation_id === post.conversation_id &&
        Date.parse(item.created_at) <= Date.parse(post.created_at),
    );
    const author = parent && page.includes?.users.find(({ id }) => id === parent.author_id);
    if (parent && author && !author.protected)
      return { id, author: author.username, text: parent.text.slice(0, 1000) };
  }
}

export async function processXMentions(job: JobRecord, signal: AbortSignal, fetchImpl = fetch) {
  const defer = (ms = mentionInterval) => ({ deferUntil: new Date(Date.now() + ms) });
  const snapshot = await db().transaction(async (tx) => {
    const work = await lockXWork(tx, job);
    if (!work) return;
    if (!canAcceptBackgroundWork(work.agent.lifecycle) || !work.repliesEnabled)
      return { waiting: true } as const;
    await deliverWaitingXArrivals(tx, work.agent.id, work.connection.userId);
    const credential = await getXUserToken(tx, work.agent.id);
    if (!credential.token) {
      await tx
        .update(xReplyCredentials)
        .set({
          mentionsPolledAt: new Date(),
          mentionsPollResult: credential.retryable
            ? 'X authorization is temporarily unavailable. Orbit will retry.'
            : 'X authorization failed. Check or reconnect the account.',
        })
        .where(eq(xReplyCredentials.agentId, work.agent.id));
    }
    return {
      connection: credential.connection ?? work.connection,
      token: credential.token,
      retryAt: credential.retryAt,
    };
  });
  if (!snapshot) return;
  if ('waiting' in snapshot) return defer();
  if (!snapshot.token)
    return defer(Math.max(mentionInterval, (snapshot.retryAt?.getTime() ?? 0) - Date.now()));
  const { connection } = snapshot;
  const url = new URL(`https://api.x.com/2/users/${xPostId.parse(connection.userId)}/mentions`);
  url.search = new URLSearchParams({
    max_results: '10',
    'tweet.fields':
      'author_id,conversation_id,created_at,entities,in_reply_to_user_id,referenced_tweets,attachments',
    'media.fields': 'type,url,alt_text',
    expansions:
      'author_id,referenced_tweets.id,referenced_tweets.id.author_id,attachments.media_keys',
    'user.fields': 'protected',
    ...(connection.mentionsSinceId ? { since_id: connection.mentionsSinceId } : {}),
    ...(connection.mentionsPageToken ? { pagination_token: connection.mentionsPageToken } : {}),
  }).toString();
  const response = await xReader(
    connection.agentId,
    undefined,
    fetchImpl,
  )(url, {
    headers: { Authorization: `Bearer ${snapshot.token}`, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  }).catch((error: unknown) => (error instanceof XReadLimitError ? error : null));
  if (response instanceof XReadLimitError) {
    await recordXPoll(connection, { mentionsPollResult: xReadLimitResult });
    return { deferUntil: response.renewsAt };
  }
  const retry = response ? xRetryAt(response) : undefined;
  const parsed = response?.ok
    ? mentionPage.safeParse(await response.json().catch(() => null))
    : null;
  return db().transaction(async (tx) => {
    const work = await lockXWork(tx, job);
    if (!work) return;
    if (!canAcceptBackgroundWork(work.agent.lifecycle) || !work.repliesEnabled) return defer();
    const current = work.connection;
    if (
      current.mentionsSinceId !== connection.mentionsSinceId ||
      current.mentionsPageToken !== connection.mentionsPageToken
    )
      return defer();
    const where = and(
      eq(xReplyCredentials.agentId, current.agentId),
      eq(xReplyCredentials.connectionId, current.connectionId),
    );
    const poll = { mentionsPolledAt: new Date() };
    if (response?.status === 401 && current.encryptedToken === connection.encryptedToken) {
      await tx.update(xReplyCredentials).set({ revokedAt: new Date() }).where(where);
    }
    if (response?.status === 400 && current.mentionsPageToken) {
      await tx
        .update(xReplyCredentials)
        .set({ mentionsPageToken: null, mentionsHighWaterId: null })
        .where(where);
    }
    if (!parsed?.success) {
      await tx
        .update(xReplyCredentials)
        .set({
          ...poll,
          mentionsPollResult: mentionPollFailure(response),
        })
        .where(where);
      return defer(Math.max(mentionInterval, (retry?.getTime() ?? 0) - Date.now()));
    }
    const page = parsed.data;
    const parentIds = page.data.flatMap((post) => [
      post.conversation_id,
      ...(post.referenced_tweets ?? [])
        .filter(({ type }) => type === 'replied_to')
        .map(({ id }) => id),
    ]);
    const confirmed = await loadConfirmedXParents(tx, current.agentId, current.userId, parentIds);
    const confirmedTexts = new Map(confirmed.map(({ id, text }) => [id, text]));
    let highest = current.mentionsHighWaterId ?? current.mentionsSinceId;
    // The oldest first, so that the agent reads a conversation in order.
    const oldestFirst = [...page.data].sort((a, b) => compareSnowflake(a.id, b.id));
    await inOrder(oldestFirst, async (post) => {
      if (!highest || compareSnowflake(post.id, highest) > 0) highest = post.id;
      const author = page.includes?.users.find(({ id }) => id === post.author_id);
      if (
        Date.now() - Date.parse(post.created_at) > arrivalWindowMs ||
        !author ||
        author.protected ||
        post.author_id === current.userId ||
        !(
          post.entities?.mentions?.some(({ id }) => id === current.userId) ||
          post.in_reply_to_user_id === current.userId
        )
      )
        return;
      const replyTo = post.referenced_tweets?.find(({ type }) => type === 'replied_to')?.id;
      const parent = mentionParent(page, post, confirmedTexts, current.username, replyTo);
      const quote = quotedOriginalContext(
        post.referenced_tweets,
        page.includes?.tweets?.filter((item) =>
          page.includes?.users.some((user) => user.id === item.author_id && !user.protected),
        ),
      );
      if (quote && parent)
        quote.posts.push({
          id: parent.id,
          role: 'Parent',
          author: parent.author,
          text: parent.text,
        });
      await recordXArrival(tx, {
        agentId: current.agentId,
        providerEventId: post.id,
        accountId: current.userId,
        threadId: post.conversation_id,
        authorId: post.author_id,
        authorUsername: author.username,
        authorName: author.name,
        providerCreatedAt: new Date(post.created_at),
        text: post.text,
        payload: {
          kind: 'mention',
          mediaContext: postMedia(post, page.includes?.media),
          ...(quote ? { discoveryThread: quote } : {}),
          connectionId: current.connectionId,
          replyRestriction: null,
          ...(parent ? { threadParent: parent } : {}),
        },
      });
    });
    const recentPage =
      page.data.length > 0 &&
      page.data.every((post) => Date.now() - Date.parse(post.created_at) <= arrivalWindowMs);
    const next = recentPage ? (page.meta.next_token ?? null) : null;
    await tx
      .update(xReplyCredentials)
      .set({
        ...poll,
        mentionsPollResult: page.data.length
          ? 'Mentions checked successfully.'
          : 'No new mentions.',
        mentionsSinceId: next ? current.mentionsSinceId : highest,
        mentionsPageToken: next,
        mentionsHighWaterId: next ? highest : null,
      })
      .where(where);
    return defer();
  });
}
