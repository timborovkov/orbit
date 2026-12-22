import { and, eq, isNull } from 'drizzle-orm';

import { db, type Tx } from '@/lib/db';
import { KNOWLEDGE_JOB_TYPE } from '@/lib/knowledge/types';
import { cancelPendingJobsForAgent } from '@/lib/queue/jobs';
import { lockApprovalAgent, recordApprovalReviews } from '@/lib/runtime/approval-work';
import { channelOutboundJobTypes } from '@/lib/runtime/channels/registry';
import { EMAIL_RECEIVE_JOB } from '@/lib/runtime/email/settings';
import { finalizeOutboundForCancelledJobs } from '@/lib/runtime/outbound/process';
import { pendingWork } from '@/lib/runtime/pending-work';
import { actionIntents, agents, emailMessages } from '@/lib/schema';

/**
 * Cancel jobs for a pause/stop transition. Pause keeps claimed work running; stop cancels it.
 * Deliveries wait out a pause and are checked in full again before they leave.
 * Knowledge ingestion jobs are excluded so documents are not left stuck in pending.
 */
export async function cancelWorkForLifecycle(
  agentId: string,
  next: 'paused' | 'stopped',
  store?: Tx,
): Promise<string[]> {
  if (!store) {
    return db().transaction(async (tx) => {
      // Lock order for cancellation: agents → jobs → sessions → comparisons (→ approvals).
      await lockApprovalAgent(tx, agentId);
      return cancelWorkForLifecycle(agentId, next, tx);
    });
  }
  // Email is still captured and threaded. A paused agent reads it after it resumes; a stopped one
  // never does.
  if (next === 'stopped')
    await store
      .update(emailMessages)
      .set({ skipReason: 'Agent is stopped.' })
      .where(
        and(
          eq(emailMessages.agentId, agentId),
          isNull(emailMessages.runId),
          isNull(emailMessages.sessionId),
          isNull(emailMessages.skipReason),
        ),
      );
  const includeClaimed = next === 'stopped';
  const cancelledIds = await cancelPendingJobsForAgent(agentId, store, {
    includeClaimed,
    excludeTypes: [
      KNOWLEDGE_JOB_TYPE,
      EMAIL_RECEIVE_JOB,
      ...(next === 'paused' ? channelOutboundJobTypes() : []),
      ...pendingWork.flatMap(({ type, keepJobForCancellation }) =>
        keepJobForCancellation ? [type] : [],
      ),
    ],
  });
  await Promise.all(
    pendingWork.map((work) =>
      work.finalizeLifecycle(store, {
        agentId,
        lifecycle: next,
        cancelledJobIds: cancelledIds,
      }),
    ),
  );
  // Cancelled outbound jobs never reach dispatch. Finalize the linked actions here.
  await finalizeOutboundForCancelledJobs(
    store,
    cancelledIds,
    `Agent ${next}; outbound send cancelled.`,
  );
  if (next === 'stopped') {
    const agent = (
      await store.select({ name: agents.name }).from(agents).where(eq(agents.id, agentId))
    ).at(0);
    const pending = await store
      .select()
      .from(actionIntents)
      .where(and(eq(actionIntents.agentId, agentId), eq(actionIntents.reviewStatus, 'pending')));
    if (agent)
      await recordApprovalReviews(store, pending, {
        actor: 'system:lifecycle-stop',
        agentName: agent.name,
        status: 'rejected',
        reason: 'Agent stopped; pending approval cancelled.',
        now: new Date(),
      });
  }
  return cancelledIds;
}
