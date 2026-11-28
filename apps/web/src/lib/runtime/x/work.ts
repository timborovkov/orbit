import { randomUUID } from 'node:crypto';

import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db, type Tx } from '@/lib/db';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { activeJobClaim, enqueueJob } from '@/lib/queue/jobs';
import type { JobRecord } from '@/lib/queue/types';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { enqueueChannelEvent } from '@/lib/runtime/channels/ingest';
import { compareSnowflake } from '@/lib/runtime/x/fixture';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { xPostId } from '@/lib/runtime/x/reply-input';
import { xRetryAt } from '@/lib/runtime/x/reply-provider';
import { X_MENTIONS_JOB, X_PROVIDER, X_PUBLICATION_JOB } from '@/lib/runtime/x/types';
import { configurations, jobs, xReplyCredentials } from '@/lib/schema';

const mentionInterval = 15 * 60_000;
type Connection = typeof xReplyCredentials.$inferSelect;

async function loadConnection(tx: Tx, agentId: string) {
  const [connection] = await tx
    .select()
    .from(xReplyCredentials)
    .where(eq(xReplyCredentials.agentId, agentId));
  return connection;
}

async function currentConfiguration(tx: Tx, agentId: string) {
  const [config] = await tx
    .select({ id: configurations.id })
    .from(configurations)
    .where(eq(configurations.agentId, agentId))
    .orderBy(desc(configurations.version))
    .limit(1);
  return config?.id;
}

export async function scheduleXWork(tx: Tx, agentId: string, reset = false) {
  const connection = await loadConnection(tx, agentId);
  if (!connection) return;
  const schedules = [
    [X_MENTIONS_JOB, connection.mentionsEnabled ? 0 : null],
    [
      X_PUBLICATION_JOB,
      connection.postIntervalHours ? connection.postIntervalHours * 3600_000 : null,
    ],
  ] as const;
  await Promise.all(
    schedules.map(async ([type, delay]) => {
      const key = `${type}:${agentId}:${connection.connectionId}`;
      const [existing] = await tx.select().from(jobs).where(eq(jobs.idempotencyKey, key));
      if (existing) {
        const active = existing.status === 'pending' || existing.status === 'claimed';
        if (!reset && active) return;
        await tx
          .update(jobs)
          .set({
            idempotencyKey: null,
            ...(active ? { status: 'cancelled', finishedAt: new Date() } : {}),
          })
          .where(eq(jobs.id, existing.id));
      }
      if (delay !== null) {
        await enqueueJob(tx, {
          type,
          payload: { agentId, connectionId: connection.connectionId },
          idempotencyKey: key,
          availableAt: new Date(Date.now() + delay),
          maxAttempts: 20,
        });
      }
    }),
  );
}

async function enqueueXPublication(
  tx: Tx,
  connection: Connection,
  configurationId: string,
  opportunity: string,
  preview: boolean,
) {
  return enqueueChannelEvent(
    tx,
    {
      agentId: connection.agentId,
      channel: X_PROVIDER,
      accountId: connection.userId,
      externalId: `publication:${opportunity}`,
      text: 'Consider publishing one useful original text post that advances your mission.',
      payload: {
        kind: 'publication',
        connectionId: connection.connectionId,
        requiresReview: preview || !connection.postAutomatic,
        publicMaterial: connection.postPublicMaterial,
      },
    },
    configurationId,
  );
}

export async function previewXPublication(tx: Tx, agentId: string, connectionId: string) {
  const agent = await lockApprovalAgent(tx, agentId);
  if (
    !agent ||
    !canAcceptBackgroundWork(agent.lifecycle) ||
    !agent.enabledTools.includes(X_POST_ACTION)
  )
    return { error: 'An active agent with the X post grant is required.' };
  const [connection, config] = await Promise.all([
    loadConnection(tx, agentId),
    currentConfiguration(tx, agentId),
  ]);
  if (!connection || connection.revokedAt || !config)
    return { error: 'Connect an X account first.' };
  if (connection.connectionId !== connectionId)
    return { error: 'The X connection has changed. Reload these settings.' };
  await enqueueXPublication(tx, connection, config, randomUUID(), true);
  return { message: 'X post preview queued for the agent.' };
}

const workPayload = z.object({ agentId: z.uuid(), connectionId: z.uuid() });

async function lockWork(tx: Tx, job: JobRecord) {
  const { agentId, connectionId } = workPayload.parse(job.payload);
  const agent = await lockApprovalAgent(tx, agentId);
  if (!agent) return;
  const [claim] = await tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(activeJobClaim(job.id, job.claimedBy ?? '', job))
    .for('update');
  if (!claim) return;
  const [connection, configurationId] = await Promise.all([
    loadConnection(tx, agentId),
    currentConfiguration(tx, agentId),
  ]);
  if (!connection || connection.connectionId !== connectionId || !configurationId) return;
  return { agent, connection, configurationId };
}

export async function processXPublication(job: JobRecord) {
  return db().transaction(async (tx) => {
    const work = await lockWork(tx, job);
    const interval = work?.connection.postIntervalHours;
    if (!work || !interval) return;
    if (
      canAcceptBackgroundWork(work.agent.lifecycle) &&
      work.agent.enabledTools.includes(X_POST_ACTION) &&
      !work.connection.revokedAt
    ) {
      await enqueueXPublication(
        tx,
        work.connection,
        work.configurationId,
        `${job.id}:${job.availableAt.toISOString()}`,
        false,
      );
    }
    return { deferUntil: new Date(Date.now() + interval * 3600_000) };
  });
}

const mentionPage = z.object({
  data: z
    .array(
      z.object({
        id: xPostId,
        text: z.string().trim().min(1).max(16000),
        author_id: xPostId,
        conversation_id: xPostId,
        created_at: z.iso.datetime({ offset: true }),
        in_reply_to_user_id: xPostId.optional(),
        entities: z
          .object({ mentions: z.array(z.object({ id: xPostId.optional() })).optional() })
          .optional(),
      }),
    )
    .max(10)
    .default([]),
  includes: z
    .object({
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

export async function processXMentions(job: JobRecord, signal: AbortSignal, fetchImpl = fetch) {
  const defer = (ms = mentionInterval) => ({ deferUntil: new Date(Date.now() + ms) });
  const snapshot = await db().transaction(async (tx) => {
    const work = await lockWork(tx, job);
    if (!work?.connection.mentionsEnabled) return;
    if (!canAcceptBackgroundWork(work.agent.lifecycle)) return { paused: true } as const;
    const credential = await getXUserToken(tx, work.agent.id);
    return {
      connection: credential.connection ?? work.connection,
      token: credential.token,
      retryAt: credential.retryAt,
    };
  });
  if (!snapshot) return;
  if ('paused' in snapshot) return defer();
  if (!snapshot.token)
    return defer(Math.max(mentionInterval, (snapshot.retryAt?.getTime() ?? 0) - Date.now()));
  const { connection } = snapshot;
  const url = new URL(`https://api.x.com/2/users/${xPostId.parse(connection.userId)}/mentions`);
  url.search = new URLSearchParams({
    max_results: '10',
    'tweet.fields': 'author_id,conversation_id,created_at,entities,in_reply_to_user_id',
    expansions: 'author_id',
    'user.fields': 'protected',
    ...(connection.mentionsSinceId ? { since_id: connection.mentionsSinceId } : {}),
    ...(connection.mentionsPageToken ? { pagination_token: connection.mentionsPageToken } : {}),
  }).toString();
  const response = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${snapshot.token}`, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  }).catch(() => null);
  if (!response) return defer();
  const retry = xRetryAt(response);
  if (retry)
    return { deferUntil: new Date(Math.max(retry.getTime(), Date.now() + mentionInterval)) };
  const parsed = response.ok
    ? mentionPage.safeParse(await response.json().catch(() => null))
    : null;
  return db().transaction(async (tx) => {
    const work = await lockWork(tx, job);
    if (!work?.connection.mentionsEnabled) return;
    if (!canAcceptBackgroundWork(work.agent.lifecycle)) return defer();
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
    if (response.status === 401 && current.encryptedToken === connection.encryptedToken) {
      await tx.update(xReplyCredentials).set({ revokedAt: new Date() }).where(where);
    }
    if (response.status === 400 && current.mentionsPageToken) {
      await tx
        .update(xReplyCredentials)
        .set({ mentionsPageToken: null, mentionsHighWaterId: null })
        .where(where);
    }
    if (!parsed?.success) return defer();
    const page = parsed.data;
    let highest = current.mentionsHighWaterId ?? current.mentionsSinceId;
    // Persist replies in each thread in chronological order so the earliest
    // reply can resolve a waiting commitment. Independent threads can overlap.
    const threadWork = new Map<string, Promise<unknown>>();
    for (const post of [...page.data].sort((a, b) => compareSnowflake(a.id, b.id))) {
      if (!highest || compareSnowflake(post.id, highest) > 0) highest = post.id;
      const author = page.includes?.users.find(({ id }) => id === post.author_id);
      if (
        Date.now() - Date.parse(post.created_at) > 48 * 3600_000 ||
        !author ||
        author.protected ||
        post.author_id === current.userId ||
        !(
          post.entities?.mentions?.some(({ id }) => id === current.userId) ||
          post.in_reply_to_user_id === current.userId
        )
      )
        continue;
      const previous = threadWork.get(post.conversation_id) ?? Promise.resolve();
      threadWork.set(
        post.conversation_id,
        previous.then(() =>
          enqueueChannelEvent(
            tx,
            {
              agentId: current.agentId,
              channel: X_PROVIDER,
              externalId: post.id,
              accountId: current.userId,
              threadId: post.conversation_id,
              authorId: post.author_id,
              authorUsername: author.username,
              authorName: author.name,
              occurredAt: new Date(post.created_at),
              text: post.text,
              isReply: post.in_reply_to_user_id === current.userId,
              recipients: [`x:${post.author_id}`],
              payload: { kind: 'mention', connectionId: current.connectionId },
            },
            work.configurationId,
          ),
        ),
      );
    }
    await Promise.all(threadWork.values());
    const recentPage =
      page.data.length > 0 &&
      page.data.every((post) => Date.now() - Date.parse(post.created_at) <= 48 * 3600_000);
    const next = recentPage ? (page.meta.next_token ?? null) : null;
    await tx
      .update(xReplyCredentials)
      .set({
        mentionsSinceId: next ? current.mentionsSinceId : highest,
        mentionsPageToken: next,
        mentionsHighWaterId: next ? highest : null,
      })
      .where(where);
    return defer();
  });
}

export async function cancelXWork(tx: Tx, agentId: string) {
  await tx
    .update(jobs)
    .set({ status: 'cancelled', finishedAt: new Date(), idempotencyKey: null })
    .where(
      and(
        inArray(jobs.type, [X_MENTIONS_JOB, X_PUBLICATION_JOB]),
        inArray(jobs.status, ['pending', 'claimed']),
        sql`${jobs.payload}->>'agentId' = ${agentId}`,
      ),
    );
}
