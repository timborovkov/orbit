import { and, eq, inArray } from 'drizzle-orm';

import { db, type Tx } from '@/lib/db';
import { inOrder } from '@/lib/in-order';
import { enqueueJob } from '@/lib/queue/jobs';
import { channelAction } from '@/lib/runtime/channels/registry';
import type { ActionIntent } from '@/lib/runtime/channels/types';
import { INTRODUCTION_REVIEW } from '@/lib/runtime/introductions/types';
import { limitDelay } from '@/lib/runtime/outbound/limits';
import {
  CHANNEL_OUTBOUND_JOB,
  EMAIL_INTRODUCTION_ACTION,
  inboundJobPriority,
  type OutboundActionStatus,
} from '@/lib/runtime/outbound/types';
import { freeTarget, neverSent } from '@/lib/runtime/outbound/withdraw';
import { reportAction } from '@/lib/runtime/sessions/store';
import { manualXReplyBlocksDelivery } from '@/lib/runtime/x/manual-reply-review';
import { actionIntents, jobs, outboundActions } from '@/lib/schema';

/** When an action may leave: after the response delay, and within the administrator's limits. */
export async function deliveryTiming(
  tx: Tx,
  intent: ActionIntent,
  outbound?: Pick<typeof outboundActions.$inferSelect, 'id' | 'threadStartedAt'>,
): Promise<{ eligibleAt?: Date; waitingFor?: string }> {
  // A thread that has begun is finished.
  if (outbound?.threadStartedAt) return {};
  const now = new Date();
  const due = intent.notBefore && intent.notBefore > now ? intent.notBefore : undefined;
  const held = await limitDelay(
    tx,
    intent.agentId,
    { type: intent.actionType, payload: intent.payload },
    outbound?.id,
    due,
  );
  return { eligibleAt: held?.until ?? due, waitingFor: held?.reason };
}

/** Queue a policy-approved intent while holding the agent lock. */
export async function enqueueOutbound(
  tx: Tx,
  intent: ActionIntent,
  actor: string,
): Promise<{ outboundId: string; jobId: string; status: OutboundActionStatus } | null> {
  const adapter = channelAction(intent.actionType)?.action;
  if (!adapter || intent.actionType === INTRODUCTION_REVIEW || intent.decision !== 'allow')
    return null;
  if (await manualXReplyBlocksDelivery(tx, intent)) return null;
  if (adapter.alwaysRequiresApproval && intent.reviewStatus !== 'approved') return null;
  const timing = await deliveryTiming(tx, intent);
  const body = typeof intent.payload.draft === 'string' ? intent.payload.draft.trim() : '';

  const existing = (
    await tx
      .select()
      .from(outboundActions)
      .where(eq(outboundActions.idempotencyKey, intent.idempotencyKey))
      .for('update')
  ).at(0);
  if (existing) {
    return {
      outboundId: existing.id,
      jobId: existing.jobId ?? '',
      status: existing.status,
    };
  }

  const byIntent = (
    await tx
      .select()
      .from(outboundActions)
      .where(eq(outboundActions.intentId, intent.id))
      .for('update')
  ).at(0);
  if (byIntent) {
    return {
      outboundId: byIntent.id,
      jobId: byIntent.jobId ?? '',
      status: byIntent.status,
    };
  }

  const outbound = (
    await tx
      .insert(outboundActions)
      .values({
        agentId: intent.agentId,
        intentId: intent.id,
        actionType: intent.actionType,
        status: 'queued',
        reason: null,
        idempotencyKey: intent.idempotencyKey,
        body,
        ...adapter.legacyReferences?.(intent),
      })
      .returning()
  ).at(0);
  if (!outbound) throw new Error('Failed to persist outbound action');

  const job = await enqueueJob(tx, {
    type: adapter.jobType ?? CHANNEL_OUTBOUND_JOB,
    availableAt: timing.eligibleAt,
    priority: timing.eligibleAt || intent.notBefore ? inboundJobPriority : undefined,
    payload: {
      outboundId: outbound.id,
      intentId: intent.id,
      agentId: intent.agentId,
      actor,
    },
    idempotencyKey: `outbound:${intent.idempotencyKey}`,
    maxAttempts: 5,
  });

  await tx
    .update(outboundActions)
    .set({ jobId: job.id, updatedAt: new Date() })
    .where(eq(outboundActions.id, outbound.id));

  return { outboundId: outbound.id, jobId: job.id, status: 'queued' };
}

export async function markOutboundStatus(
  store: Tx,
  outboundId: string,
  update: {
    status: OutboundActionStatus;
    reason?: string | null;
    provider?: string | null;
    providerMessageId?: string | null;
    providerResult?: Record<string, unknown> | null;
    dispatchedAt?: Date | null;
    dispatchAttempt?: number | null;
    completedAt?: Date | null;
  },
) {
  const now = new Date();
  await store
    .update(outboundActions)
    .set({
      status: update.status,
      updatedAt: now,
      ...(update.reason !== undefined ? { reason: update.reason } : {}),
      ...(update.provider !== undefined ? { provider: update.provider } : {}),
      ...(update.providerMessageId !== undefined
        ? { providerMessageId: update.providerMessageId }
        : {}),
      ...(update.providerResult !== undefined ? { providerResult: update.providerResult } : {}),
      ...(update.dispatchedAt !== undefined ? { dispatchedAt: update.dispatchedAt } : {}),
      ...(update.dispatchAttempt !== undefined ? { dispatchAttempt: update.dispatchAttempt } : {}),
      ...(update.completedAt !== undefined ? { completedAt: update.completedAt } : {}),
    })
    .where(eq(outboundActions.id, outboundId));
  if (['sent', 'blocked', 'failed'].includes(update.status))
    await reportOutcomes(store, [outboundId]);
}

/**
 * Tell the agent what became of its finished deliveries. One that was blocked before it reached
 * the provider gives up its target, which the agent may then propose again.
 */
export async function reportOutcomes(store: Tx, outboundIds: string[]) {
  if (!outboundIds.length) return;
  const rows = await store
    .select({ intent: actionIntents, outbound: outboundActions, job: jobs })
    .from(outboundActions)
    .leftJoin(jobs, eq(jobs.id, outboundActions.jobId))
    .innerJoin(actionIntents, eq(actionIntents.id, outboundActions.intentId))
    .where(inArray(outboundActions.id, outboundIds));
  await inOrder(rows, async ({ intent, outbound, job }) => {
    // While its job is claimed, the current attempt is the one that blocked it.
    const attempts = job?.status === 'claimed' ? job.attempts - 1 : job?.attempts;
    // An introduction is its own target, whose agreements and draft stay on record.
    const reusable = outbound.actionType !== EMAIL_INTRODUCTION_ACTION;
    if (reusable && outbound.status === 'blocked' && neverSent(outbound, attempts))
      await freeTarget(store, intent.id, outbound, outbound.reason ?? 'Not delivered.');
    await reportAction(
      store,
      intent,
      outbound.status === 'sent'
        ? {
            type: 'action.sent',
            text: `Delivered.${outbound.providerMessageId ? ` Provider ID: ${outbound.providerMessageId}.` : ''}`,
          }
        : { type: 'action.not_sent', text: `Not delivered. ${outbound.reason ?? ''}` },
    );
  });
}

export async function loadOutboundForDispatch(outboundId: string, store = db()) {
  return (
    await store
      .select({
        outbound: outboundActions,
        intent: actionIntents,
      })
      .from(outboundActions)
      .innerJoin(actionIntents, eq(actionIntents.id, outboundActions.intentId))
      .where(eq(outboundActions.id, outboundId))
      .limit(1)
  ).at(0);
}

export async function claimOutboundForSending(tx: Tx, outboundId: string) {
  const row = (
    await tx.select().from(outboundActions).where(eq(outboundActions.id, outboundId)).for('update')
  ).at(0);
  if (!row) return null;
  if (row.status === 'sent') return { row, alreadySent: true as const };
  if (row.status === 'blocked' || row.status === 'failed') {
    return { row, alreadySent: false as const, terminal: true as const };
  }
  if (row.status === 'sending' && row.providerMessageId) {
    return { row, alreadySent: true as const, reconciled: true as const };
  }
  await tx
    .update(outboundActions)
    .set({
      status: 'sending',
      dispatchedAt: row.dispatchedAt ?? new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(outboundActions.id, outboundId), eq(outboundActions.status, row.status)));
  return { row: { ...row, status: 'sending' as const }, alreadySent: false as const };
}
