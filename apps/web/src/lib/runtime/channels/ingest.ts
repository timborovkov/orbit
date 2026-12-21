import { and, desc, eq, isNull, or } from 'drizzle-orm';
import { z } from 'zod';

import { db, type Tx } from '@/lib/db';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { recipientId } from '@/lib/policy/scopes';
import { activeJobClaim, enqueueJob } from '@/lib/queue/jobs';
import type { JobRecord } from '@/lib/queue/types';
import { activeConfiguration } from '@/lib/runtime/active-configuration';
import { channelAdapter } from '@/lib/runtime/channels/registry';
import { linkReplyCommitments, resolveConversationReply } from '@/lib/runtime/follow-ups/replies';
import {
  bindRoutineResponse,
  inboundJobPriority,
  registerRoutineResponse,
  routineResponseStatus,
} from '@/lib/runtime/routines/responses';
import { admitRun } from '@/lib/runtime/run-admission';
import {
  agentIntroductionRecipients,
  agents,
  configurations,
  jobs,
  sourceEvents,
} from '@/lib/schema';

export const CHANNEL_EVENT_JOB = 'channel.event';

const eventInput = z.object({
  agentId: z.uuid(),
  channel: z.string(),
  externalId: z.string().min(1).max(500),
  accountId: z.string().min(1).max(500).optional(),
  threadId: z.string().min(1).max(500).optional(),
  responseBranch: z.string().max(500).optional(),
  isReply: z.boolean().default(false),
  text: z.string().trim().min(1).max(16000),
  authorId: z.string().min(1).max(500).optional(),
  authorUsername: z.string().max(500).optional(),
  authorName: z.string().max(500).optional(),
  occurredAt: z.date().optional(),
  payload: z.record(z.string(), z.unknown()).default({}),
  recipients: z.array(recipientId).max(2).default([]),
});

/** Persist normalized evidence under the agent lock before advancing a provider cursor. */
export async function persistChannelEvent(
  tx: Tx,
  event: typeof sourceEvents.$inferInsert,
  options: { isReply?: boolean } = {},
) {
  const publicPost = event.provider === 'x' && /^\d+$/.test(event.providerEventId);
  const [existing] = await tx
    .select()
    .from(sourceEvents)
    .where(
      and(
        eq(sourceEvents.agentId, event.agentId),
        eq(sourceEvents.provider, event.provider),
        eq(sourceEvents.providerEventId, event.providerEventId),
        publicPost
          ? event.accountId
            ? or(eq(sourceEvents.accountId, event.accountId), isNull(sourceEvents.accountId))
            : undefined
          : event.accountId
            ? eq(sourceEvents.accountId, event.accountId)
            : isNull(sourceEvents.accountId),
      ),
    )
    .orderBy(sourceEvents.accountId)
    .limit(1);
  if (existing) {
    if (!publicPost || event.payload?.kind === 'feed-post') return;
    const payload =
      event.accountId && !existing.accountId
        ? { ...existing.payload, ...event.payload }
        : { ...event.payload, ...existing.payload };
    if (event.payload?.kind === 'own-post-quote' && event.payload.discoveryThread)
      payload.discoveryThread = event.payload.discoveryThread;
    // A directly addressed post can qualify even if discovery filtered it out.
    const promote = Boolean(event.accountId && !existing.accountId);
    const [updated] = await tx
      .update(sourceEvents)
      .set({
        payload,
        accountId: existing.accountId ?? event.accountId,
        threadId: existing.threadId ?? event.threadId,
        authorId: existing.authorId ?? event.authorId,
        // Discovery saves filtered-out posts without author profiles; a later sighting fills them in.
        authorUsername: existing.authorUsername ?? event.authorUsername,
        authorName: existing.authorName ?? event.authorName,
        providerCreatedAt: existing.providerCreatedAt ?? event.providerCreatedAt,
        ...(promote && !existing.runId
          ? { admissionStatus: 'pending' as const, admissionReason: null }
          : {}),
      })
      .where(eq(sourceEvents.id, existing.id))
      .returning();
    if (promote && updated.threadId && options.isReply)
      await resolveConversationReply(
        tx,
        {
          agentId: updated.agentId,
          channel: updated.provider,
          accountId: updated.accountId,
          conversationId: updated.threadId,
        },
        { kind: 'event', id: updated.id, occurredAt: updated.providerCreatedAt },
      );
    return promote ? updated : undefined;
  }
  const [source] = await tx.insert(sourceEvents).values(event).onConflictDoNothing().returning();
  if (source?.threadId && options.isReply) {
    await resolveConversationReply(
      tx,
      {
        agentId: source.agentId,
        channel: source.provider,
        accountId: source.accountId,
        conversationId: source.threadId,
      },
      { kind: 'event', id: source.id, occurredAt: source.providerCreatedAt },
    );
  }
  return source;
}

/**
 * Authenticated adapters resolve the agent and channel server-side. Use the provider
 * account when event or thread IDs are account-local, and a stable conversation ID
 * for threadId. Author IDs must identify the same person across that channel.
 */
export async function ingestChannelEvent(input: z.input<typeof eventInput>) {
  const event = eventInput.parse(input);
  if (!channelAdapter(event.channel)) throw new Error('Channel is not registered.');
  return db().transaction(async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.id, event.agentId))
      .for('update');
    if (!agent || !canAcceptBackgroundWork(agent.lifecycle)) return null;
    const [config] = await tx
      .select({ id: configurations.id })
      .from(configurations)
      .where(activeConfiguration(event.agentId))
      .orderBy(desc(configurations.version))
      .limit(1);
    if (!config) return null;
    return enqueueChannelEvent(tx, event, config.id);
  });
}

export async function enqueueChannelEvent(
  tx: Tx,
  input: z.input<typeof eventInput>,
  configurationId: string,
) {
  const event = eventInput.parse(input);
  const source = await persistChannelEvent(
    tx,
    {
      agentId: event.agentId,
      provider: event.channel,
      providerEventId: event.externalId,
      accountId: event.accountId,
      threadId: event.threadId,
      admissionStatus: 'pending',
      text: event.text,
      authorId: event.authorId,
      authorUsername: event.authorUsername,
      authorName: event.authorName,
      providerCreatedAt: event.occurredAt,
      payload: event.payload,
    },
    { isReply: event.isReply },
  );
  if (!source) return null;
  const routine = inboundEventRoutine(event.channel, event.payload.kind);
  if (routine) {
    const reason = await registerRoutineResponse(tx, {
      agentId: source.agentId,
      routineId: routine.id,
      sourceId: source.id,
      receivedAt: source.ingestedAt,
      occurredAt: event.occurredAt,
      conversation: [
        event.accountId ?? '',
        event.threadId ?? event.externalId,
        event.authorId ?? event.externalId,
        event.responseBranch ?? '',
      ],
    });
    if (source.runId) {
      await bindRoutineResponse(
        tx,
        { agentId: source.agentId, routineId: routine.id, sourceId: source.id },
        source.runId,
      );
      return null;
    }
    if (reason) {
      await tx
        .update(sourceEvents)
        .set({ admissionStatus: 'rejected', admissionReason: reason })
        .where(eq(sourceEvents.id, source.id));
      return null;
    }
  }
  const job = await enqueueJob(tx, {
    type: CHANNEL_EVENT_JOB,
    priority: routine ? inboundJobPriority : undefined,
    payload: {
      agentId: event.agentId,
      sourceId: source.id,
      configurationId,
      recipients: event.recipients,
    },
    idempotencyKey: `channel.event:${source.id}`,
  });
  return { sourceId: source.id, jobId: job.id };
}

function inboundEventRoutine(channel: string, kind: unknown) {
  return typeof kind === 'string'
    ? channelAdapter(channel)?.routines?.find(
        (routine) => routine.trigger === 'inbound' && routine.eventKinds?.includes(kind),
      )
    : undefined;
}

const eventJob = z.object({
  agentId: z.uuid(),
  sourceId: z.uuid(),
  configurationId: z.uuid(),
  recipients: z.array(recipientId).max(2),
});

export async function processChannelEventJob(job: JobRecord) {
  const payload = eventJob.parse(job.payload);
  return db().transaction(async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.id, payload.agentId))
      .for('update');
    if (!agent) return;
    const [claim] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(activeJobClaim(job.id, job.claimedBy ?? '', job), eq(jobs.type, CHANNEL_EVENT_JOB)),
      )
      .for('update');
    if (!claim) return;
    const [source] = await tx
      .select()
      .from(sourceEvents)
      .where(and(eq(sourceEvents.id, payload.sourceId), eq(sourceEvents.agentId, payload.agentId)))
      .for('update');
    if (!source || source.runId || source.admissionStatus === 'rejected') return;
    const admitted = canAcceptBackgroundWork(agent.lifecycle)
      ? await admitChannelEvent(tx, agent, source, {
          configurationId: payload.configurationId,
          input: source.text,
          recipients: payload.recipients,
          actor: `system:${source.provider}`,
        })
      : { error: `Agent is ${agent.lifecycle}.` };
    if (!('error' in admitted) || !admitted.error) return;
    const violation = 'budgetViolation' in admitted ? admitted.budgetViolation : undefined;
    await tx
      .update(sourceEvents)
      .set({
        admissionStatus: violation ? 'deferred' : 'rejected',
        admissionReason: admitted.error,
      })
      .where(eq(sourceEvents.id, source.id));
    if (violation) {
      return { deferUntil: new Date(Date.now() + (violation === 'concurrency' ? 5_000 : 60_000)) };
    }
  });
}

/** Link durable evidence to its run and queue job in the same transaction. */
export async function admitChannelEvent(
  tx: Tx,
  agent: typeof agents.$inferSelect,
  source: typeof sourceEvents.$inferSelect,
  input: { configurationId: string; input: string; actor: string; recipients?: string[] },
) {
  const adapter = channelAdapter(source.provider);
  if (!adapter || source.agentId !== agent.id || source.runId)
    return { error: 'Channel source is unavailable.' };
  const routine = inboundEventRoutine(source.provider, source.payload.kind);
  if (routine) {
    const stale = await routineResponseStatus(tx, {
      agentId: agent.id,
      routineId: routine.id,
      sourceId: source.id,
    });
    if (stale) return { error: stale };
  }
  const discovery = input.actor === 'system:x-discovery';
  const assigned =
    discovery &&
    (
      await tx
        .select({ id: agentIntroductionRecipients.id })
        .from(agentIntroductionRecipients)
        .where(eq(agentIntroductionRecipients.agentId, agent.id))
        .limit(1)
    )[0];
  const admitted = await admitRun(tx, agent, {
    ...input,
    priority: routine ? inboundJobPriority : undefined,
    toolFlow:
      source.providerEventId.startsWith('publication:') && source.payload.kind === 'publication'
        ? 'publication'
        : discovery || (source.provider === 'x' && source.payload.kind === 'following')
          ? 'discovery'
          : 'replies',
    introductionWork: Boolean(assigned) && source.payload.kind !== 'publication',
    origin: adapter.legacyOrigin ?? 'channel',
    channel: adapter.id,
  });
  if ('runId' in admitted && admitted.runId) {
    if (routine)
      await bindRoutineResponse(
        tx,
        {
          agentId: agent.id,
          routineId: routine.id,
          sourceId: source.id,
        },
        admitted.runId,
      );
    await linkReplyCommitments(tx, agent.id, { kind: 'event', id: source.id }, admitted.runId);
    await tx
      .update(sourceEvents)
      .set({
        runId: admitted.runId,
        ...(source.admissionStatus ? { admissionStatus: 'admitted', admissionReason: null } : {}),
      })
      .where(eq(sourceEvents.id, source.id));
  }
  return admitted;
}
