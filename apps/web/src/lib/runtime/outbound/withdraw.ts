import { and, eq, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { INTRODUCTION_REVIEW } from '@/lib/runtime/introductions/types';
import { DM_ACTION, DM_WAITING } from '@/lib/runtime/x/dm/input';
import { actionIntents, jobs, outboundActions, policyDecisions } from '@/lib/schema';

const reason = 'Withdrawn by the agent.';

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
  const untouched =
    outbound?.status === 'queued' &&
    !outbound.dispatchedAt &&
    !outbound.threadStartedAt &&
    outbound.dispatchAttempt === null;
  if (outbound ? !untouched : intent.reviewStatus !== 'pending')
    return { error: 'Too late: this action is already decided, on its way or finished.' };
  const now = new Date();
  // The key names the target. Freed, it lets the agent propose something better for it.
  const idempotencyKey = `withdrawn:${intentId}`;
  if (outbound) {
    await tx
      .update(outboundActions)
      .set({ status: 'blocked', reason, idempotencyKey, completedAt: now, updatedAt: now })
      .where(eq(outboundActions.id, outbound.id));
    if (outbound.jobId) {
      await tx.update(jobs).set({ idempotencyKey }).where(eq(jobs.id, outbound.jobId));
      // A claimed job finds the action blocked and stops.
      await tx
        .update(jobs)
        .set({ status: 'cancelled', finishedAt: now, updatedAt: now })
        .where(and(eq(jobs.id, outbound.jobId), eq(jobs.status, 'pending')));
    }
  }
  await tx
    .update(actionIntents)
    .set({
      decision: 'deny',
      reasons: [reason],
      idempotencyKey,
      ...(intent.reviewStatus === 'pending' && {
        reviewStatus: 'rejected',
        reviewedBy: 'agent',
        reviewedAt: now,
        reviewExpiresAt: null,
        reviewNote: 'withdrawn',
      }),
    })
    .where(eq(actionIntents.id, intentId));
  // The message waits for an answer again.
  if (intent.actionType === DM_ACTION)
    await tx.execute(
      sql`update x_dm_messages set status=${DM_WAITING},intent_id=null,draft=null where intent_id=${intentId} and agent_id=${agentId}`,
    );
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
