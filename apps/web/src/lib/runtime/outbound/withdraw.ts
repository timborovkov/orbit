import { and, eq, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { channelAction } from '@/lib/runtime/channels/registry';
import type { OutboundRow } from '@/lib/runtime/channels/types';
import { INTRODUCTION_REVIEW } from '@/lib/runtime/introductions/types';
import { DM_WAITING } from '@/lib/runtime/x/dm/input';
import { actionIntents, jobs, outboundActions, policyDecisions } from '@/lib/schema';

const reason = 'Withdrawn by the agent.';

/**
 * Whether an unfinished or blocked delivery certainly never reached its provider. `attempts` are
 * those of its job. Without a dispatch marker, any of them may have been accepted unnoticed.
 */
export function neverSent(outbound: OutboundRow, attempts = Infinity) {
  return (
    !outbound.providerMessageId &&
    !outbound.threadStartedAt &&
    !outbound.threadPostIds.length &&
    (Boolean(channelAction(outbound.actionType)?.action.requiresDispatchMarker) || attempts <= 0)
  );
}

/**
 * Give up an action's target, so that the agent may propose something else for it. Only for an
 * action that never reached its provider: the key is what keeps a target from being acted on twice.
 */
export async function freeTarget(
  tx: Tx,
  intentId: string,
  outbound: Pick<OutboundRow, 'id' | 'jobId'> | undefined,
  why: string,
) {
  const idempotencyKey = `unsent:${intentId}`;
  if (outbound) {
    await tx
      .update(outboundActions)
      .set({ idempotencyKey })
      .where(eq(outboundActions.id, outbound.id));
    if (outbound.jobId)
      await tx.update(jobs).set({ idempotencyKey }).where(eq(jobs.id, outbound.jobId));
  }
  await tx
    .update(actionIntents)
    .set({ decision: 'deny', reasons: [why], idempotencyKey })
    .where(eq(actionIntents.id, intentId));
  await tx.execute(
    sql`UPDATE x_dm_messages SET intent_id=NULL,draft=NULL,status=${DM_WAITING} WHERE intent_id=${intentId}`,
  );
}

/**
 * Take back an action that nobody has approved yet or that has not left yet. The caller holds
 * the agent's lock, which reviews and deliveries take before they decide anything.
 */
export async function withdrawAction(
  tx: Tx,
  agentId: string,
  intentId: string,
): Promise<{ withdrawn: true } | { error: string }> {
  const [intent] = await tx
    .select()
    .from(actionIntents)
    .where(and(eq(actionIntents.id, intentId), eq(actionIntents.agentId, agentId)))
    .for('update');
  if (!intent) return { error: 'You have no action with this id.' };
  if (intent.actionType === INTRODUCTION_REVIEW)
    return { error: 'Only your administrator can decide on an introduction.' };
  const [outbound] = await tx
    .select()
    .from(outboundActions)
    .where(eq(outboundActions.intentId, intentId))
    .for('update');
  const [job] = outbound?.jobId
    ? await tx
        .select({ attempts: jobs.attempts })
        .from(jobs)
        .where(eq(jobs.id, outbound.jobId))
        .for('update')
    : [];
  const untouched =
    outbound?.status === 'queued' &&
    !outbound.dispatchedAt &&
    outbound.dispatchAttempt === null &&
    neverSent(outbound, job?.attempts);
  if (outbound ? !untouched : intent.reviewStatus !== 'pending')
    return { error: 'Too late: this action is already decided, on its way or finished.' };
  const now = new Date();
  if (outbound) {
    await tx
      .update(outboundActions)
      .set({ status: 'blocked', reason, completedAt: now, updatedAt: now })
      .where(eq(outboundActions.id, outbound.id));
    if (outbound.jobId) {
      // A claimed job finds the action blocked and stops.
      await tx
        .update(jobs)
        .set({ status: 'cancelled', finishedAt: now, updatedAt: now })
        .where(and(eq(jobs.id, outbound.jobId), eq(jobs.status, 'pending')));
    }
  }
  await freeTarget(tx, intentId, outbound, reason);
  if (intent.reviewStatus === 'pending')
    await tx
      .update(actionIntents)
      .set({
        reviewStatus: 'rejected',
        reviewedBy: 'agent',
        reviewedAt: now,
        reviewExpiresAt: null,
        reviewNote: 'withdrawn',
      })
      .where(eq(actionIntents.id, intentId));
  await tx.insert(policyDecisions).values({
    agentId,
    runId: intent.runId,
    sessionId: intent.sessionId,
    actionType: intent.actionType,
    intentId,
    decision: 'deny',
    reasons: [reason],
    actor: 'agent',
  });
  return { withdrawn: true };
}
