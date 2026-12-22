import { randomUUID } from 'node:crypto';

import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db, type Tx } from '@/lib/db';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { activeJobClaim, enqueueJob, releaseClaim } from '@/lib/queue/jobs';
import type { JobRecord } from '@/lib/queue/types';
import { activeConfigurationId } from '@/lib/runtime/active-configuration';
import { lockApprovalAgent, recordApprovalReviews } from '@/lib/runtime/approval-work';
import { enqueueChannelEvent } from '@/lib/runtime/channels/ingest';
import { configureRoutineJob } from '@/lib/runtime/routines/jobs';
import { latestRoutineSetting } from '@/lib/runtime/routines/responses';
import { X_PUBLISH_ROUTINE, X_REPLY_ROUTINE } from '@/lib/runtime/routines/settings';
import { X_OUT_OF_CREDITS } from '@/lib/runtime/x/credits';
import { DM_ACTION, DM_EVALUATE, DM_POLL } from '@/lib/runtime/x/dm/input';
import { nextEditorialOpportunity } from '@/lib/runtime/x/editorial-policy';
import { compareSnowflake } from '@/lib/runtime/x/fixture';
import { loadConfirmedXParents } from '@/lib/runtime/x/mention-context';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { postMedia } from '@/lib/runtime/x/post-media';
import { X_POST_ACTION, xPublishingSettings } from '@/lib/runtime/x/publication-input';
import { X_REPLY_ACTION, xPostId } from '@/lib/runtime/x/reply-input';
import { xRetryAt } from '@/lib/runtime/x/reply-provider';
import { quotedOriginalContext, xThreadPost } from '@/lib/runtime/x/thread-context';
import {
  X_ENGAGEMENT_JOB,
  X_MENTIONS_JOB,
  X_OWN_REPLIES_JOB,
  X_PROVIDER,
  X_PUBLICATION_JOB,
} from '@/lib/runtime/x/types';
import { actionIntents, agents, jobs, runs, xReplyCredentials } from '@/lib/schema';

const mentionInterval = 15 * 60_000;
type Connection = typeof xReplyCredentials.$inferSelect;

async function loadConnection(tx: Tx, agentId: string) {
  const [connection] = await tx
    .select()
    .from(xReplyCredentials)
    .where(eq(xReplyCredentials.agentId, agentId));
  return connection;
}

export async function scheduleXWork(tx: Tx, agentId: string, reset = false, only?: string) {
  const connection = await loadConnection(tx, agentId);
  if (!connection) return;
  const [publishing, replies] = await Promise.all([
    xPublicationSettings(tx, connection),
    latestRoutineSetting(tx, agentId, X_REPLY_ROUTINE),
  ]);
  const checkReplies =
    (replies.enabled ?? connection.mentionsEnabled) && replies.mode !== 'disabled';
  const schedules = [
    [DM_POLL, connection.dmEnabledAt ? 0 : null],
    [X_MENTIONS_JOB, checkReplies ? 0 : null],
    [X_OWN_REPLIES_JOB, checkReplies ? 0 : null],
    [X_PUBLICATION_JOB, publicationDelay(publishing)],
  ] as const;
  await Promise.all(
    schedules.map(async ([type, delay]) => {
      if (only && type !== only) return;
      if (reset && !only && type === DM_POLL) return;
      await configureRoutineJob(
        tx,
        {
          type,
          payload: { agentId, connectionId: connection.connectionId },
          idempotencyKey: `${type}:${agentId}:${connection.connectionId}`,
          availableAt: new Date(Date.now() + (delay ?? 0)),
          maxAttempts: 20,
        },
        delay !== null,
        reset,
      );
    }),
  );
}

export async function xPublicationSettings(tx: Tx, connection: Connection) {
  const settings = await latestRoutineSetting(tx, connection.agentId, X_PUBLISH_ROUTINE);
  const interval = xPublishingSettings.shape.postIntervalHours.safeParse(settings.intervalHours);
  const intervalHours = interval.success ? interval.data : connection.postIntervalHours;
  const mode = settings.mode ?? (connection.postAutomatic ? 'automatic' : 'approval');
  return {
    enabled: settings.enabled !== false && mode !== 'disabled',
    mode,
    intervalHours,
    editorialPolicy: settings.editorialPolicy,
    explicitlyEnabled: settings.enabled === true,
  };
}

function publicationDelay(settings: Awaited<ReturnType<typeof xPublicationSettings>>) {
  if (!settings.enabled) return null;
  if (settings.intervalHours) return settings.intervalHours * 3600000;
  if (!settings.explicitlyEnabled || !settings.editorialPolicy) return null;
  const now = new Date();
  return nextEditorialOpportunity(settings.editorialPolicy, now).getTime() - now.getTime();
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
      text: 'Consider publishing one useful publication that advances your mission.',
      payload: {
        kind: 'publication',
        connectionId: connection.connectionId,
        requiresReview:
          preview || (await xPublicationSettings(tx, connection)).mode !== 'automatic',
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
    activeConfigurationId(tx, agentId),
  ]);
  if (!connection || connection.revokedAt || !config)
    return { error: 'Connect an X account first.' };
  if (connection.connectionId !== connectionId)
    return { error: 'The X connection has changed. Reload these settings.' };
  await enqueueXPublication(tx, connection, config, randomUUID(), true);
  return { message: 'X post preview queued for the agent.' };
}

const workPayload = z.object({
  agentId: z.uuid(),
  connectionId: z.uuid(),
  oneOff: z.boolean().optional(),
});

export async function lockXWork(tx: Tx, job: JobRecord) {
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
    activeConfigurationId(tx, agentId),
  ]);
  if (!connection || connection.connectionId !== connectionId || !configurationId) return;
  return { agent, connection, configurationId };
}

export async function scheduleXPublicationOpportunity(
  tx: Tx,
  agentId: string,
  runId: string,
  executionToken: string,
  availableAt: Date,
) {
  const agent = await lockApprovalAgent(tx, agentId);
  if (
    !agent ||
    !canAcceptBackgroundWork(agent.lifecycle) ||
    !agent.enabledTools.includes(X_POST_ACTION)
  )
    return { error: 'The X publishing grant is unavailable.' };
  const [[run], connection] = await Promise.all([
    tx
      .select({ id: runs.id })
      .from(runs)
      .where(
        and(
          eq(runs.id, runId),
          eq(runs.agentId, agentId),
          eq(runs.executionToken, executionToken),
          eq(runs.status, 'running'),
          sql`${runs.expiresAt} > now()`,
        ),
      ),
    loadConnection(tx, agentId),
  ]);
  if (!run || !connection || connection.revokedAt)
    return { error: 'The run or connected X account is unavailable.' };
  const settings = await xPublicationSettings(tx, connection);
  if (!settings.enabled || (!settings.explicitlyEnabled && !settings.intervalHours))
    return { error: 'Enable the X publishing routine first.' };
  if (availableAt.getTime() <= Date.now()) return { error: 'Choose a future time.' };
  const job = await enqueueJob(tx, {
    type: X_PUBLICATION_JOB,
    idempotencyKey: `routine:once:${agentId}:${runId}:x.publication`,
    availableAt,
    payload: { agentId, connectionId: connection.connectionId, oneOff: true },
  });
  return { jobId: job.id, scheduledAt: job.availableAt.toISOString() };
}

export async function processXPublication(job: JobRecord) {
  return db().transaction(async (tx) => {
    const work = await lockXWork(tx, job);
    if (!work) return;
    const settings = await xPublicationSettings(tx, work.connection);
    const delay = publicationDelay(settings);
    const { oneOff } = workPayload.parse(job.payload);
    if (!settings.enabled || (!oneOff && delay === null)) return;
    if (!oneOff && delay !== null) {
      // Advance the recurrence in the same transaction as the event.
      const next = new Date(Date.now() + delay);
      if (!(await releaseClaim(job.id, job.claimedBy ?? '', tx, next, job))) return;
    }

    if (
      canAcceptBackgroundWork(work.agent.lifecycle) &&
      work.agent.enabledTools.includes(X_POST_ACTION) &&
      !work.connection.revokedAt
    ) {
      await enqueueXPublication(
        tx,
        work.connection,
        work.configurationId,
        oneOff ? job.id : `${job.id}:${job.availableAt.toISOString()}`,
        false,
      );
    }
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
    const routine = await latestRoutineSetting(tx, work.agent.id, X_REPLY_ROUTINE);
    if (!(routine.enabled ?? work.connection.mentionsEnabled) || routine.mode === 'disabled')
      return;
    if (!canAcceptBackgroundWork(work.agent.lifecycle)) return { paused: true } as const;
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
  if ('paused' in snapshot) return defer();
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
  const response = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${snapshot.token}`, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  }).catch(() => null);
  const retry = response ? xRetryAt(response) : undefined;
  const parsed = response?.ok
    ? mentionPage.safeParse(await response.json().catch(() => null))
    : null;
  return db().transaction(async (tx) => {
    const work = await lockXWork(tx, job);
    if (!work) return;
    const routine = await latestRoutineSetting(tx, work.agent.id, X_REPLY_ROUTINE);
    if (!(routine.enabled ?? work.connection.mentionsEnabled) || routine.mode === 'disabled')
      return;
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
              responseBranch: replyTo,
              authorId: post.author_id,
              authorUsername: author.username,
              authorName: author.name,
              occurredAt: new Date(post.created_at),
              text: post.text,
              isReply: post.in_reply_to_user_id === current.userId,
              recipients: [`x:${post.author_id}`],
              payload: {
                kind: 'mention',
                mediaContext: postMedia(post, page.includes?.media),
                ...(quote ? { discoveryThread: quote } : {}),
                connectionId: current.connectionId,
                ...(parent ? { threadParent: parent } : {}),
              },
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

export async function cancelXWork(tx: Tx, agentId: string, agentName: string, actor: string) {
  const pending = await tx
    .select({
      id: actionIntents.id,
      agentId: actionIntents.agentId,
      runId: actionIntents.runId,
      actionType: actionIntents.actionType,
    })
    .from(actionIntents)
    .where(
      and(
        eq(actionIntents.agentId, agentId),
        eq(actionIntents.actionType, DM_ACTION),
        eq(actionIntents.reviewStatus, 'pending'),
      ),
    );
  await recordApprovalReviews(tx, pending, {
    actor,
    agentName,
    status: 'rejected',
    reason: 'The original X DM connection was removed.',
    now: new Date(),
  });
  await tx
    .update(agents)
    .set({ enabledTools: sql`${agents.enabledTools} - ${DM_ACTION}::text` })
    .where(eq(agents.id, agentId));
  // Preserve the original binding of replies saved before connection IDs existed.
  await tx
    .update(actionIntents)
    .set({
      payload: sql`${actionIntents.payload} || jsonb_build_object('connectionId', ${xReplyCredentials.connectionId})`,
    })
    .from(xReplyCredentials)
    .where(
      and(
        eq(actionIntents.agentId, agentId),
        eq(actionIntents.agentId, xReplyCredentials.agentId),
        eq(actionIntents.actionType, X_REPLY_ACTION),
        sql`${actionIntents.payload}->>'xUserId' = ${xReplyCredentials.userId}`,
        sql`NOT (${actionIntents.payload} ? 'connectionId')`,
      ),
    );
  await tx
    .update(jobs)
    .set({ status: 'cancelled', finishedAt: new Date(), idempotencyKey: null })
    .where(
      and(
        inArray(jobs.type, [
          X_ENGAGEMENT_JOB,
          X_MENTIONS_JOB,
          X_OWN_REPLIES_JOB,
          X_PUBLICATION_JOB,
          DM_POLL,
          DM_EVALUATE,
        ]),
        inArray(jobs.status, ['pending', 'claimed']),
        sql`${jobs.payload}->>'agentId' = ${agentId}`,
      ),
    );
}
