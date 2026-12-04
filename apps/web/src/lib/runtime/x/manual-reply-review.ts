import { and, eq, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { xPostId } from '@/lib/runtime/x/reply-input';
import { type actionIntents, agents, runs, sourceEvents, xReplyReviews } from '@/lib/schema';

export const manualXReplyMessage = 'Saved for manual X reply review.';

/** All delivery callers hold the agent lock before checking the current setting. */
export async function manualXReplyActive(tx: Tx, agentId: string) {
  const [agent] = await tx
    .select({ enabled: agents.manualXReplyReview })
    .from(agents)
    .where(eq(agents.id, agentId));
  return agent?.enabled === true;
}

export async function manualXReplyBlocksDelivery(
  tx: Tx,
  intent: Pick<typeof actionIntents.$inferSelect, 'agentId' | 'actionType' | 'movedToManualReview'>,
) {
  return (
    intent.actionType === 'x.reply' &&
    (intent.movedToManualReview || (await manualXReplyActive(tx, intent.agentId)))
  );
}

/** Called before considering API policy. A matching saved draft stays manual across retries. */
export async function routeManualXReply(
  tx: Tx,
  input: {
    agentId: string;
    runId: string;
    targetRunId: string;
    executionToken: string;
    originKey: string;
    draft: string | null;
    rationale?: string | null;
    manualAtStart: boolean;
  },
) {
  const agent = await lockApprovalAgent(tx, input.agentId);
  if (!agent) return { error: 'Agent unavailable.' };
  const [existing] = await tx
    .select({ id: xReplyReviews.id })
    .from(xReplyReviews)
    .where(
      and(eq(xReplyReviews.agentId, input.agentId), eq(xReplyReviews.originKey, input.originKey)),
    );
  if (existing) return existing;
  if (!agent.manualXReplyReview && !input.manualAtStart) return null;

  const [run] = await tx
    .select({ id: runs.id })
    .from(runs)
    .where(
      and(
        eq(runs.agentId, input.agentId),
        eq(runs.id, input.runId),
        eq(runs.executionToken, input.executionToken),
        eq(runs.status, 'running'),
        sql`${runs.expiresAt} > now()`,
        sql`${runs.origin} not in ('replay', 'playground', 'admin_chat')`,
      ),
    )
    .for('update');
  if (!run || agent.lifecycle === 'paused' || agent.lifecycle === 'stopped')
    return { error: 'This run is no longer available for drafting.' };
  if (!input.draft?.trim()) return { error: 'A written X reply is required.' };
  if (!input.rationale?.trim()) return { error: 'Explain why this conversation warrants a reply.' };
  const [event] = await tx
    .select()
    .from(sourceEvents)
    .where(
      and(
        eq(sourceEvents.agentId, input.agentId),
        eq(sourceEvents.runId, input.targetRunId),
        eq(sourceEvents.provider, 'x'),
      ),
    );
  if (
    !event ||
    !xPostId.safeParse(event.providerEventId).success ||
    !event.authorId ||
    !xPostId.safeParse(event.authorId).success
  )
    return { error: 'Choose a saved X post with a known author.' };

  const [review] = await tx
    .insert(xReplyReviews)
    .values({
      agentId: input.agentId,
      runId: run.id,
      sourceEventId: event.id,
      postId: event.providerEventId,
      originKey: input.originKey,
      originalDraft: input.draft,
      rationale: input.rationale,
    })
    .returning({ id: xReplyReviews.id });
  return review;
}
