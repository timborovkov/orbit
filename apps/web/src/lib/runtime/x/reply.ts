import { and, eq, isNull, ne, or, sql } from 'drizzle-orm';

import type { Db, Tx } from '@/lib/db';
import { browserReplyExists } from '@/lib/runtime/browser/submit';
import type { ActionIntent, ChannelAction } from '@/lib/runtime/channels/types';
import type { OutboundProposal, Session } from '@/lib/runtime/sessions/types';
import { xReplyPostId } from '@/lib/runtime/x/grants';
import { getXUserToken, markXTokenRevoked } from '@/lib/runtime/x/oauth';
import { xReader } from '@/lib/runtime/x/reads';
import {
  legacyXReplyKey,
  X_REPLY_ACTION,
  xPostId,
  xReplyDraft,
  xReplyKey,
} from '@/lib/runtime/x/reply-input';
import { deliverXReply } from '@/lib/runtime/x/reply-provider';
import { X_ARRIVAL_KINDS, X_PROVIDER } from '@/lib/runtime/x/types';
import {
  actionIntents,
  agents,
  sourceEvents,
  xReplyCredentials,
  xReplyReviewOutcomes,
  xReplyReviews,
} from '@/lib/schema';

export const OTHER_AGENT_ACCOUNT =
  'Another Orbit agent runs this X account. Orbit agents do not engage with each other.';

/** Two agents that answer each other would never stop. */
export async function runByAnotherAgent(store: Db | Tx, agentId: string, xUserId: string) {
  const [other] = await store
    .select({ agentId: xReplyCredentials.agentId })
    .from(xReplyCredentials)
    .where(and(ne(xReplyCredentials.agentId, agentId), eq(xReplyCredentials.userId, xUserId)))
    .limit(1);
  return Boolean(other);
}

/** The recorded post a reply answers, if it belongs to the account that is connected now. */
export async function loadXReplyTarget(
  store: Db | Tx,
  agentId: string,
  source: { postId: string } | { runId: string },
) {
  const [event] = await store
    .select({
      id: sourceEvents.id,
      kind: sql<string | null>`${sourceEvents.payload}->>'kind'`,
      ingestedAt: sourceEvents.ingestedAt,
      postId: sourceEvents.providerEventId,
      authorId: sourceEvents.authorId,
      userId: xReplyCredentials.userId,
      connectionId: xReplyCredentials.connectionId,
      sourceAccount: sourceEvents.accountId,
      sourcePayload: sourceEvents.payload,
    })
    .from(sourceEvents)
    .leftJoin(xReplyCredentials, eq(xReplyCredentials.agentId, sourceEvents.agentId))
    .where(
      and(
        'postId' in source
          ? eq(sourceEvents.providerEventId, source.postId)
          : eq(sourceEvents.runId, source.runId),
        eq(sourceEvents.agentId, agentId),
        eq(sourceEvents.provider, X_PROVIDER),
        or(isNull(sourceEvents.accountId), eq(sourceEvents.accountId, xReplyCredentials.userId)),
      ),
    )
    // The row that names the account holds how the author addressed it.
    .orderBy(sql`${sourceEvents.accountId} nulls last`)
    .limit(1);
  if (
    !event?.authorId ||
    (event.sourcePayload.kind === 'feed-post' &&
      (event.sourcePayload.accountId !== event.userId ||
        event.sourcePayload.connectionId !== event.connectionId)) ||
    (event.sourceAccount &&
      (event.sourceAccount !== event.userId ||
        event.sourcePayload.connectionId !== event.connectionId)) ||
    !xPostId.safeParse(event.authorId).success ||
    !xPostId.safeParse(event.postId).success
  )
    return null;
  return {
    sourceEventId: event.id,
    postId: event.postId,
    authorId: event.authorId,
    userId: event.userId,
    connectionId: event.connectionId,
    recipient: `x:${event.authorId}`,
    /** When a post that addressed the account was recorded. */
    arrivedAt: X_ARRIVAL_KINDS.some((kind) => kind === event.kind) ? event.ingestedAt : undefined,
    restriction: (await runByAnotherAgent(store, agentId, event.authorId))
      ? OTHER_AGENT_ACCOUNT
      : typeof event.sourcePayload.replyRestriction === 'string'
        ? event.sourcePayload.replyRestriction
        : null,
  };
}

export { xReplySecretSubject } from '@/lib/runtime/x/oauth';

/** The caller holds the agent lock shared with policy and account changes. */
async function resolveXReplyKey(tx: Tx, agentId: string, userId: string | null, postId: string) {
  const legacyKey = legacyXReplyKey(agentId, postId);
  const [legacy] = await tx
    .select({ payload: actionIntents.payload })
    .from(actionIntents)
    .where(
      and(
        eq(actionIntents.agentId, agentId),
        eq(actionIntents.actionType, X_REPLY_ACTION),
        eq(actionIntents.idempotencyKey, legacyKey),
      ),
    );
  return legacy && (legacy.payload.xUserId ?? null) === userId
    ? legacyKey
    : xReplyKey(agentId, userId, postId);
}

export async function validateXReplyApproval(tx: Tx, intent: ActionIntent) {
  if (!xReplyDraft.safeParse(intent.payload.draft).success) {
    return 'Enter an X reply of 1 to 280 characters without additional mentions.';
  }
  const target = await loadXReplyTarget(tx, intent.agentId, { postId: xReplyPostId(intent) });
  if (
    !target ||
    intent.recipients.length !== 1 ||
    intent.recipients[0] !== target.recipient ||
    (intent.idempotencyKey !== xReplyKey(intent.agentId, target.userId, target.postId) &&
      intent.idempotencyKey !== legacyXReplyKey(intent.agentId, target.postId))
  ) {
    return 'X replies require a matching source post and author.';
  }
  if (target.restriction) return target.restriction;
}

export const prepareXReplyDelivery: ChannelAction['prepareDelivery'] = async (
  tx,
  outbound,
  intent,
) => {
  const [connection] = await tx
    .select()
    .from(xReplyCredentials)
    .where(eq(xReplyCredentials.agentId, outbound.agentId));
  if (!connection) return { error: 'Connect an X user with write access before sending replies.' };
  if (
    intent.payload.xUserId !== connection.userId ||
    (intent.payload.connectionId !== undefined &&
      intent.payload.connectionId !== connection.connectionId)
  ) {
    return { error: 'This proposal belongs to a different X connection.' };
  }
  const error = await validateXReplyApproval(tx, intent);
  if (error) return { error };
  const target = await loadXReplyTarget(tx, intent.agentId, { postId: xReplyPostId(intent) });
  if (!target) return { error: 'X source post is unavailable.' };
  const draft = xReplyDraft.safeParse(outbound.body);
  if (!draft.success) return { error: 'The saved X reply draft is invalid.' };
  if (!connection.aiReplyApprovedAt || !connection.aiReplyApprovedBy) {
    return { error: 'Confirm on the X page that X approved AI replies for this account.' };
  }
  const credential = await getXUserToken(tx, outbound.agentId, false);
  if (!credential.token) return { error: credential.error ?? 'The X credential is unavailable.' };
  const { token } = credential;
  return {
    recipients: [target.recipient],
    send: async (signal) => {
      const result = await deliverXReply({
        token,
        userId: connection.userId,
        authorId: target.authorId,
        postId: target.postId,
        text: draft.data,
        signal,
        fetchImpl: xReader(outbound.agentId, tx),
      });
      if ('raw' in result && result.raw?.status === 401)
        await markXTokenRevoked(tx, outbound.agentId);
      return result;
    },
  };
};

/**
 * An answer to a recorded post. One post gets one reply, whichever way it is sent. With manual
 * review, the draft waits for an administrator who posts it by hand. The caller holds the agent
 * lock.
 */
export async function proposeXReply(
  tx: Tx,
  session: Session,
  input: { postId: string; text: string; reason: string },
): Promise<OutboundProposal | { error: string }> {
  const { agentId, simulated } = session;
  const { postId, reason } = input;
  const draft = xReplyDraft.safeParse(input.text);
  if (!draft.success) return { error: 'Write 1 to 280 characters without @mentions.' };
  const target = await loadXReplyTarget(tx, agentId, { postId });
  if (!target) {
    // A test records no posts, and its reply goes nowhere.
    if (simulated)
      return { candidate: { type: X_REPLY_ACTION, recipients: [], payload: { ...input, postId } } };
    return { error: 'Read this post with x_read_post before you reply to it.' };
  }
  if (target.authorId === target.userId) return { error: 'This is your own post.' };
  const [[reviewed], [agent]] = await Promise.all([
    tx
      .select({ status: xReplyReviewOutcomes.status })
      .from(xReplyReviews)
      .leftJoin(xReplyReviewOutcomes, eq(xReplyReviewOutcomes.reviewId, xReplyReviews.id))
      .where(
        and(
          eq(xReplyReviews.agentId, agentId),
          eq(xReplyReviews.postId, postId),
          or(isNull(xReplyReviewOutcomes.status), eq(xReplyReviewOutcomes.status, 'posted')),
        ),
      )
      .orderBy(sql`${xReplyReviewOutcomes.status} nulls last`)
      .limit(1),
    tx.select({ manual: agents.manualXReplyReview }).from(agents).where(eq(agents.id, agentId)),
  ]);
  if (reviewed?.status === 'posted')
    return { error: 'An administrator already posted your reply to this post.' };
  // Also after manual review was switched off: the administrator may still post that draft.
  if (reviewed) return { error: 'Your earlier draft for this post still waits for review.' };
  if (await browserReplyExists(tx, agentId, postId))
    return { error: 'You already replied to this post from your browser.' };
  const key = await resolveXReplyKey(tx, agentId, target.userId, postId);
  const candidate = {
    type: X_REPLY_ACTION,
    recipients: [target.recipient],
    payload: {
      draft: draft.data,
      reason,
      postId,
      xUserId: target.userId,
      connectionId: target.connectionId,
    },
  };
  if (!agent?.manual) {
    if (target.restriction) return { error: target.restriction };
    return { candidate: { ...candidate, idempotencyKey: key }, respondsTo: target.arrivedAt };
  }
  const [sent] = await tx
    .select({ id: actionIntents.id })
    .from(actionIntents)
    .where(
      and(
        eq(actionIntents.agentId, agentId),
        eq(actionIntents.idempotencyKey, key),
        eq(actionIntents.decision, 'allow'),
        eq(actionIntents.movedToManualReview, false),
      ),
    );
  if (sent) return { error: 'You already replied to this post.' };
  return {
    candidate,
    async onRecorded(intentId) {
      const [intent] = await tx
        .select({ decision: actionIntents.decision })
        .from(actionIntents)
        .where(eq(actionIntents.id, intentId));
      if (simulated || intent?.decision !== 'suppressed') return;
      await tx
        .insert(xReplyReviews)
        .values({
          agentId,
          sessionId: session.id,
          sourceEventId: target.sourceEventId,
          postId,
          originKey: `intent:${intentId}`,
          originalDraft: draft.data,
          rationale: reason,
        })
        .onConflictDoNothing();
    },
  };
}
