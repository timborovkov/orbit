import { and, eq } from 'drizzle-orm';

import { db } from '@/lib/db';
import { authorizeAction, type PolicyContext } from '@/lib/policy/gateway';
import { enqueueChannelEvent } from '@/lib/runtime/channels/ingest';
import { agents, runs, sourceEvents, xReplyCredentials } from '@/lib/schema';

export interface FeedReplyTarget {
  postId: string;
  authorId: string;
  evidence: Record<string, unknown>;
  text: string;
  accountId: string;
  connectionId: string;
  conversationId?: string;
  createdAt?: string;
}

export async function reviewFeedPost(
  policy: PolicyContext,
  executionToken: string,
  callId: string,
  target: FeedReplyTarget,
) {
  const runId = policy.runId;
  if (!runId) return { error: 'A running agent is required.' };
  return db().transaction(async (tx) => {
    const decision = await authorizeAction(
      policy,
      {
        type: 'social.review_feed_post',
        readOnly: true,
        executionToken,
        idempotencyKey: `feed-review:${runId}:${callId}`,
      },
      tx,
    );
    if (decision.decision !== 'allow')
      return { error: 'Feed reply evaluation is unavailable for this run.' };
    const [run] = await tx
      .select({
        configurationId: runs.configurationId,
        parent: sourceEvents.payload,
        lifecycle: agents.lifecycle,
      })
      .from(runs)
      .innerJoin(agents, eq(agents.id, runs.agentId))
      .leftJoin(sourceEvents, eq(sourceEvents.runId, runs.id))
      .where(eq(runs.id, runId));
    if (!run || run.parent?.kind === 'feed-post')
      return { error: 'Feed evaluations cannot start another feed evaluation.' };
    const [account] = await tx
      .select({ revokedAt: xReplyCredentials.revokedAt })
      .from(xReplyCredentials)
      .where(
        and(
          eq(xReplyCredentials.agentId, policy.agentId),
          eq(xReplyCredentials.userId, target.accountId),
          eq(xReplyCredentials.connectionId, target.connectionId),
        ),
      );
    if (!account || account.revokedAt)
      return { error: 'The connected X account has changed. Read the feed again.' };
    const queued = await enqueueChannelEvent(
      tx,
      {
        agentId: policy.agentId,
        channel: 'x',
        externalId: target.postId,
        threadId: target.conversationId ?? target.postId,
        text: target.text.slice(0, 16000),
        occurredAt: target.createdAt ? new Date(target.createdAt) : undefined,
        authorId: target.authorId,
        recipients: [`x:${target.authorId}`],
        payload: {
          ...target.evidence,
          kind: 'feed-post',
          shadowFeedDraft: policy.lifecycle === 'shadow' || run.lifecycle === 'shadow',
          accountId: target.accountId,
          connectionId: target.connectionId,
        },
      },
      run.configurationId,
    );
    return {
      status: queued ? 'Queued for reply evaluation.' : 'This post was already discovered.',
    };
  });
}
