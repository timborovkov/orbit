import { and, eq, inArray, lte } from 'drizzle-orm';

import { db, type Tx } from '@/lib/db';
import { inOrder } from '@/lib/in-order';
import { INTRODUCTION_REVIEW } from '@/lib/runtime/introductions/types';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import { ensureMission, reportAction } from '@/lib/runtime/sessions/store';
import { recordApprovalDecision } from '@/lib/runtime/telemetry';
import { actionIntents, agents, audit, policyDecisions } from '@/lib/schema';

type ApprovalAgent = typeof agents.$inferSelect;
type ApprovalIntent = Pick<
  typeof actionIntents.$inferSelect,
  'id' | 'agentId' | 'runId' | 'sessionId' | 'actionType'
>;

/** Their proposals keep their own record of what became of the review. */
const introductionReviews = [INTRODUCTION_REVIEW, EMAIL_INTRODUCTION_ACTION];

const expiredApprovalReason = 'Approval expired without an administrator decision.';

export async function lockApprovalAgent(tx: Tx, agentId: string) {
  return (await tx.select().from(agents).where(eq(agents.id, agentId)).for('update')).at(0);
}

/** Write the intent, policy decision and audit entry together. The caller owns the agent lock. */
export async function recordApprovalReviews(
  tx: Tx,
  intents: ApprovalIntent[],
  review: {
    actor: string;
    agentName: string;
    status: 'approved' | 'rejected';
    reason: string;
    now: Date;
    payload?: Record<string, unknown>;
    note?: string | null;
    /**
     * Policy outcome after an approval re-check. Defaults to `suppressed` for
     * approved proposals without a write adapter (historical behaviour).
     */
    decision?: 'allow' | 'deny' | 'suppressed';
  },
) {
  if (intents.length === 0) return;
  const approved = review.status === 'approved';
  const decision = approved ? (review.decision ?? 'suppressed') : 'deny';
  const reviewed = await tx
    .update(actionIntents)
    .set({
      decision,
      reasons: [review.reason],
      reviewStatus: review.status,
      reviewedBy: review.actor,
      reviewedAt: review.now,
      reviewExpiresAt: null,
      reviewNote: review.note ?? null,
      ...(review.payload ? { payload: review.payload } : {}),
    })
    .where(
      inArray(
        actionIntents.id,
        intents.map((intent) => intent.id),
      ),
    )
    .returning();
  // An agent that has only worked in runs so far gets its mission here, to learn the decision.
  if (reviewed.some(({ runId }) => runId)) await ensureMission(tx, reviewed[0].agentId);
  await inOrder(reviewed, (intent) =>
    reportAction(tx, intent, {
      type: approved ? 'action.approved' : 'action.rejected',
      text: [
        review.reason,
        review.note && review.note !== 'expired' ? `Note: ${review.note}` : '',
        review.note === 'expired' && !introductionReviews.includes(intent.actionType)
          ? 'You may propose it again if it still makes sense.'
          : '',
        review.payload && typeof review.payload.originalDraft === 'string'
          ? `The approved text is ${JSON.stringify(review.payload.draft)}`
          : '',
      ]
        .filter(Boolean)
        .join(' '),
    }),
  );
  await tx.insert(policyDecisions).values(
    intents.map(({ id, agentId, runId, sessionId, actionType }) => ({
      intentId: id,
      agentId,
      runId,
      sessionId,
      actionType,
      decision,
      reasons: [review.reason],
      actor: review.actor,
    })),
  );
  await tx.insert(audit).values(
    intents.map(({ id, actionType }) => ({
      actor: review.actor,
      action: `${approved ? 'Approved' : 'Rejected'} ${actionType} for ${review.agentName} (${id}). ${review.reason}`,
    })),
  );
}

export async function expireStaleApprovals(actor = 'system:approval-expiry') {
  const candidates = await db()
    .select({ id: actionIntents.id, agentId: actionIntents.agentId })
    .from(actionIntents)
    .where(
      and(
        eq(actionIntents.reviewStatus, 'pending'),
        lte(actionIntents.reviewExpiresAt, new Date()),
      ),
    )
    .orderBy(actionIntents.reviewExpiresAt)
    .limit(100);
  let expired = 0;
  for (const { id, agentId } of candidates) {
    const intent = await db().transaction(async (tx) => {
      const agent = await lockApprovalAgent(tx, agentId);
      if (!agent) return;
      const now = new Date();
      const intent = (
        await tx
          .select()
          .from(actionIntents)
          .where(
            and(
              eq(actionIntents.id, id),
              eq(actionIntents.reviewStatus, 'pending'),
              lte(actionIntents.reviewExpiresAt, now),
            ),
          )
          .for('update')
      ).at(0);
      if (!intent) return;
      await expireApproval(tx, agent, intent, now, actor);
      return intent;
    });
    if (intent) {
      expired++;
      recordApprovalDecision({
        intentId: intent.id,
        agentId,
        sessionId: intent.sessionId,
        decision: 'rejected',
      });
    }
  }
  return { expired };
}

export async function expireApproval(
  tx: Tx,
  agent: ApprovalAgent,
  intent: ApprovalIntent,
  now: Date,
  actor = 'system:approval-expiry',
  reason = expiredApprovalReason,
) {
  await recordApprovalReviews(tx, [intent], {
    actor,
    agentName: agent.name,
    status: 'rejected',
    reason,
    now,
    note: 'expired',
  });
  // Nobody decided anything, so the agent may propose something for the same target again.
  if (introductionReviews.includes(intent.actionType)) return;
  const { freeTarget } = await import('@/lib/runtime/outbound/withdraw');
  await freeTarget(tx, intent.id, undefined, reason);
}
