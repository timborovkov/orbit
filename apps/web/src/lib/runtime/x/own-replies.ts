import { and, desc, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { enqueueJob } from '@/lib/queue/jobs';
import type { JobRecord } from '@/lib/queue/types';
import { enqueueChannelEvent } from '@/lib/runtime/channels/ingest';
import { latestRoutineSetting } from '@/lib/runtime/routines/responses';
import { X_REPLY_ROUTINE } from '@/lib/runtime/routines/settings';
import { compareSnowflake } from '@/lib/runtime/x/fixture';
import { createLiveXSearchAdapter, XSearchRequestError } from '@/lib/runtime/x/live';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { X_REPLY_ACTION, xPostId } from '@/lib/runtime/x/reply-input';
import {
  X_ENGAGEMENT_JOB,
  X_PROVIDER,
  type XSearchAdapter,
  type XSearchResult,
} from '@/lib/runtime/x/types';
import { lockXWork } from '@/lib/runtime/x/work';
import { actionIntents, outboundActions, xReplyCredentials } from '@/lib/schema';

const pollInterval = 60_000;
const threadWindow = 24 * 3600_000;
const refs = z.array(z.object({ id: xPostId, type: z.string() }));
const entities = z.object({
  mentions: z.array(z.object({ id: xPostId.optional() })).optional(),
});

const defer = (ms = pollInterval) => ({ deferUntil: new Date(Date.now() + ms) });

export async function availableXReplyWork(tx: Parameters<typeof lockXWork>[0], job: JobRecord) {
  const work = await lockXWork(tx, job);
  if (
    !work ||
    work.connection.revokedAt ||
    !canAcceptBackgroundWork(work.agent.lifecycle) ||
    !work.agent.enabledTools.includes(X_REPLY_ACTION)
  )
    return;
  const settings = await latestRoutineSetting(tx, work.agent.id, X_REPLY_ROUTINE);
  if (!(settings.enabled ?? work.connection.mentionsEnabled) || settings.mode === 'disabled')
    return;
  return { ...work, monitorEngagement: settings.monitorEngagement };
}

export async function processXOwnReplies(
  job: JobRecord,
  signal: AbortSignal,
  search: XSearchAdapter = createLiveXSearchAdapter(),
) {
  const snapshot = await db().transaction(async (tx) => {
    const work = await availableXReplyWork(tx, job);
    if (!work) return;
    const { connection } = work;
    const publications = await tx
      .select({ id: outboundActions.providerMessageId, text: outboundActions.body })
      .from(outboundActions)
      .innerJoin(actionIntents, eq(actionIntents.id, outboundActions.intentId))
      .where(
        and(
          eq(outboundActions.agentId, work.agent.id),
          eq(outboundActions.status, 'sent'),
          sql`not (coalesce(${actionIntents.payload}->>'richDraft','false') = 'true' AND ${outboundActions.body} LIKE E'Repost:\\n%')`,
          eq(outboundActions.actionType, X_POST_ACTION),
          sql`${actionIntents.payload}->>'accountId' = ${connection.userId}`,
          gt(outboundActions.completedAt, new Date(Date.now() - threadWindow)),
        ),
      )
      .orderBy(desc(outboundActions.completedAt))
      .limit(10);
    if (work.monitorEngagement) {
      const bucket = Math.floor(Date.now() / (15 * pollInterval));
      await Promise.all(
        publications.flatMap((post) => {
          if (!post.id || !xPostId.safeParse(post.id).success) return [];
          return ['quote_tweets', 'retweeted_by'].map((feed) =>
            enqueueJob(tx, {
              type: X_ENGAGEMENT_JOB,
              payload: {
                agentId: work.agent.id,
                connectionId: connection.connectionId,
                postId: post.id,
                feed,
              },
              idempotencyKey: [
                X_ENGAGEMENT_JOB,
                connection.connectionId,
                post.id,
                feed,
                bucket,
              ].join(':'),
            }),
          );
        }),
      );
    }
    return {
      connection,
      roots: publications.flatMap(({ id, text }) =>
        id && xPostId.safeParse(id).success ? [{ id, text }] : [],
      ),
    };
  });
  if (!snapshot) return defer();
  if (!snapshot.roots.length) return defer();
  const { connection, roots } = snapshot;
  const availability = search.availability();
  let result: XSearchResult | undefined;
  let failure: unknown;
  if (availability.available) {
    try {
      result = await search.searchRecent({
        query: '(' + roots.map(({ id }) => 'conversation_id:' + id).join(' OR ') + ')',
        sinceId: connection.ownRepliesSinceId,
        untilId: connection.ownRepliesUntilId ?? undefined,
        startTime: new Date(Date.now() - threadWindow).toISOString(),
        postType: 'reply',
        maxPages: 2,
        maxResults: 100,
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      });
    } catch (error) {
      failure = error;
    }
    signal.throwIfAborted();
  }
  return db().transaction(async (tx) => {
    const work = await availableXReplyWork(tx, job);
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
          ownRepliesPollResult: availability.available
            ? 'X recent search could not check replies. Orbit will retry.'
            : 'X recent search access is unavailable for replies to own posts.',
        })
        .where(match);
      if (!availability.available) return defer(15 * pollInterval);
      if (failure instanceof XSearchRequestError) {
        if (failure.retryAt) return { deferUntil: failure.retryAt };
        if (failure.status >= 400 && failure.status < 500 && failure.status !== 408)
          return defer(15 * pollInterval);
      }
      return defer();
    }
    const texts = new Map(roots.map(({ id, text }) => [id, text]));
    const threadWork = new Map<string, Promise<unknown>>();
    const known = new Map(result.posts.map((post) => [post.id, post]));
    for (const post of [...result.posts].sort((a, b) => compareSnowflake(a.id, b.id))) {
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
        continue;
      const references = refs.safeParse(post.raw.referenced_tweets).data ?? [];
      const parent = references.find(({ type }) => type === 'replied_to')?.id;
      if (!parent) continue;
      const mentions = entities.safeParse(post.raw.entities).data?.mentions ?? [];
      const parentPost = known.get(parent);
      const previous = threadWork.get(root) ?? Promise.resolve();
      threadWork.set(
        root,
        previous.then(() =>
          enqueueChannelEvent(
            tx,
            {
              agentId: current.agentId,
              accountId: current.userId,
              channel: X_PROVIDER,
              externalId: post.id,
              authorId: author,
              authorUsername: post.authorUsername,
              authorName: post.authorName,
              recipients: ['x:' + author],
              occurredAt,
              text: post.text.slice(0, 16000),
              isReply: true,
              threadId: root,
              responseBranch: parent,
              payload: {
                kind: 'own-post-reply',
                mediaContext: post.raw.mediaContext,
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
                replyRestriction:
                  mentions.some(({ id }) => id === current.userId) ||
                  references.some(({ type }) => type === 'quoted')
                    ? null
                    : 'X requires the original author to mention this account or quote one of its posts.',
              },
            },
            work.configurationId,
          ),
        ),
      );
    }
    await Promise.all(threadWork.values());
    const highWater = current.ownRepliesHighWaterId ?? result.newestId;
    const oldest = result.posts.at(0)?.id;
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
    return defer(more ? 250 : pollInterval);
  });
}
