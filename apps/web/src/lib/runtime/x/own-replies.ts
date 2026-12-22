import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import { inOrder } from '@/lib/in-order';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import type { JobRecord } from '@/lib/queue/types';
import { arrivalWindowMs, recordXArrival } from '@/lib/runtime/x/arrivals';
import { xFailure } from '@/lib/runtime/x/credits';
import { searchRecentXPosts, XSearchRequestError } from '@/lib/runtime/x/live';
import { recentXPublications } from '@/lib/runtime/x/mention-context';
import { xReader, XReadLimitError } from '@/lib/runtime/x/reads';
import { xPostId } from '@/lib/runtime/x/reply-input';
import { resolveXBearerToken } from '@/lib/runtime/x/settings';
import { compareSnowflake } from '@/lib/runtime/x/snowflake';
import { lockXWork, recordXPoll, xReadLimitResult } from '@/lib/runtime/x/work';
import { xReplyCredentials } from '@/lib/schema';

const pollInterval = 15 * 60_000;
const refs = z.array(z.object({ id: xPostId, type: z.string() }));
const entities = z.object({
  mentions: z.array(z.object({ id: xPostId.optional() })).optional(),
});

const defer = (ms = pollInterval) => ({ deferUntil: new Date(Date.now() + ms) });

async function availableWork(tx: Parameters<typeof lockXWork>[0], job: JobRecord) {
  const work = await lockXWork(tx, job);
  return work &&
    !work.connection.revokedAt &&
    canAcceptBackgroundWork(work.agent.lifecycle) &&
    work.repliesEnabled
    ? work
    : undefined;
}

/** X only accepts an API reply to a post that mentions the account or quotes it. */
export function xReplyRestriction(
  post: { raw: Record<string, unknown> },
  accountId: string | undefined,
) {
  const mentions = entities.safeParse(post.raw.entities).data?.mentions ?? [];
  const references = refs.safeParse(post.raw.referenced_tweets).data ?? [];
  return mentions.some(({ id }) => id === accountId) ||
    references.some(({ type }) => type === 'quoted')
    ? null
    : 'X requires the original author to mention this account or quote one of its posts.';
}

/**
 * Find comments deeper in the threads under the agent's own recent posts. A comment that names
 * the account already arrives with its mentions, so it is left out here instead of paid for twice.
 */
export async function processXOwnReplies(
  job: JobRecord,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
) {
  const snapshot = await db().transaction(async (tx) => {
    const work = await availableWork(tx, job);
    if (!work) return;
    const { connection } = work;
    const publications = await recentXPublications(
      tx,
      work.agent.id,
      connection.userId,
      new Date(Date.now() - arrivalWindowMs),
    );
    return { connection, roots: publications.filter((post) => post.root) };
  });
  if (!snapshot?.roots.length) return defer();
  const { connection, roots } = snapshot;
  const token = resolveXBearerToken();
  let result: Awaited<ReturnType<typeof searchRecentXPosts>> | undefined;
  let failure: unknown;
  if (token) {
    try {
      result = await searchRecentXPosts(
        {
          query: `(${roots.map(({ id }) => 'conversation_id:' + id).join(' OR ')}) is:reply -@${connection.username} -from:${connection.username}`,
          sinceId: connection.ownRepliesSinceId,
          untilId: connection.ownRepliesUntilId ?? undefined,
          startTime: new Date(Date.now() - arrivalWindowMs).toISOString(),
          maxResults: 25,
        },
        {
          token,
          fetch: xReader(connection.agentId, undefined, fetchImpl),
          signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
        },
      );
    } catch (error) {
      if (error instanceof XReadLimitError) {
        await recordXPoll(connection, { ownRepliesPollResult: xReadLimitResult });
        return { deferUntil: error.renewsAt };
      }
      failure = error;
    }
    signal.throwIfAborted();
  }
  return db().transaction(async (tx) => {
    const work = await availableWork(tx, job);
    if (!work) return defer();
    const current = work.connection;
    if (
      current.ownRepliesSinceId !== connection.ownRepliesSinceId ||
      current.ownRepliesUntilId !== connection.ownRepliesUntilId
    )
      return defer();
    const match = and(
      eq(xReplyCredentials.agentId, connection.agentId),
      eq(xReplyCredentials.connectionId, connection.connectionId),
    );
    const observed = { ownRepliesPolledAt: new Date() };
    if (!result) {
      await tx
        .update(xReplyCredentials)
        .set({
          ...observed,
          ownRepliesPollResult: token
            ? xFailure(
                failure instanceof XSearchRequestError ? failure.status : undefined,
                'X recent search could not check replies. Orbit will retry.',
              )
            : 'X recent search access is unavailable for replies to own posts.',
        })
        .where(match);
      const retryAt = failure instanceof XSearchRequestError ? failure.retryAt : undefined;
      return { deferUntil: retryAt ?? defer().deferUntil };
    }
    const texts = new Map(roots.map(({ id, text }) => [id, text]));
    const known = new Map(result.posts.map((post) => [post.id, post]));
    const oldestFirst = [...result.posts].sort((a, b) => compareSnowflake(a.id, b.id));
    await inOrder(oldestFirst, async (post) => {
      const root = post.conversationId;
      const author = post.authorId;
      const earlier = root ? texts.get(root) : undefined;
      const occurredAt = post.createdAt && new Date(post.createdAt);
      if (
        !root ||
        !earlier ||
        !author ||
        author === current.userId ||
        !xPostId.safeParse(post.id).success ||
        !xPostId.safeParse(author).success ||
        !occurredAt ||
        !Number.isFinite(occurredAt.getTime()) ||
        !post.text.trim()
      )
        return;
      const references = refs.safeParse(post.raw.referenced_tweets).data ?? [];
      const parent = references.find(({ type }) => type === 'replied_to')?.id;
      if (!parent) return;
      const parentPost = known.get(parent);
      await recordXArrival(tx, {
        agentId: current.agentId,
        accountId: current.userId,
        providerEventId: post.id,
        authorId: author,
        authorUsername: post.authorUsername,
        authorName: post.authorName,
        providerCreatedAt: occurredAt,
        text: post.text.slice(0, 16000),
        threadId: root,
        payload: {
          kind: 'own-post-reply',
          connectionId: current.connectionId,
          threadParent: { id: root, author: current.username, text: earlier },
          ...(parentPost && parent !== root && parentPost.authorId
            ? {
                discoveryThread: {
                  notes: [],
                  posts: [
                    {
                      id: root,
                      role: 'Root',
                      author: current.userId,
                      text: earlier.slice(0, 1000),
                    },
                    {
                      id: parent,
                      role: 'Parent',
                      author: parentPost.authorId,
                      text: parentPost.text.slice(0, 1000),
                    },
                  ],
                },
              }
            : {}),
          replyRestriction: xReplyRestriction(post, current.userId),
        },
      });
    });
    const highWater = current.ownRepliesHighWaterId ?? result.posts.at(0)?.id;
    const oldest = result.posts.at(-1)?.id;
    const more =
      result.hasMore && xPostId.safeParse(oldest).success && oldest !== current.ownRepliesUntilId;
    await tx
      .update(xReplyCredentials)
      .set({
        ...observed,
        ownRepliesSinceId: more
          ? current.ownRepliesSinceId
          : (highWater ?? current.ownRepliesSinceId),
        ownRepliesUntilId: more ? oldest : null,
        ownRepliesHighWaterId: more ? highWater : null,
        ownRepliesPollResult: 'Replies to own posts checked.',
      })
      .where(match);
    return defer();
  });
}
