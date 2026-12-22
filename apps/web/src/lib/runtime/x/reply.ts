import { and, eq } from 'drizzle-orm';

import type { Db, Tx } from '@/lib/db';
import type { ActionIntent, ChannelAction } from '@/lib/runtime/channels/types';
import { discoveryApprovalBlockReason } from '@/lib/runtime/x/discovery-filters/server';
import { getXUserToken, markXTokenRevoked } from '@/lib/runtime/x/oauth';
import {
  legacyXReplyKey,
  X_REPLY_ACTION,
  xPostId,
  xReplyDraft,
  xReplyKey,
} from '@/lib/runtime/x/reply-input';
import { deliverXReply } from '@/lib/runtime/x/reply-provider';
import { X_PROVIDER } from '@/lib/runtime/x/types';
import { actionIntents, sourceEvents, xReplyCredentials } from '@/lib/schema';

export async function loadXReplyTarget(store: Db | Tx, agentId: string, runId: string) {
  const [event] = await store
    .select({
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
        eq(sourceEvents.runId, runId),
        eq(sourceEvents.agentId, agentId),
        eq(sourceEvents.provider, X_PROVIDER),
      ),
    );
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
    postId: event.postId,
    authorId: event.authorId,
    userId: event.userId,
    connectionId: event.connectionId,
    recipient: `x:${event.authorId}`,
    restriction:
      event.sourcePayload.kind === 'own-post-reply' &&
      typeof event.sourcePayload.replyRestriction === 'string'
        ? event.sourcePayload.replyRestriction
        : null,
  };
}

export { xReplySecretSubject } from '@/lib/runtime/x/oauth';

/** The caller holds the agent lock shared with policy and account changes. */
export async function resolveXReplyKey(
  tx: Tx,
  agentId: string,
  userId: string | null,
  postId: string,
) {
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
  const target =
    intent.runId &&
    (await loadXReplyTarget(tx, intent.agentId, intent.toolTargetRunId ?? intent.runId));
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
  const stale = await discoveryApprovalBlockReason(tx, {
    ...intent,
    runId: intent.toolTargetRunId ?? intent.runId,
  });
  if (stale) return stale;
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
  const target =
    intent.runId &&
    (await loadXReplyTarget(tx, intent.agentId, intent.toolTargetRunId ?? intent.runId));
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
      });
      if ('raw' in result && result.raw?.status === 401)
        await markXTokenRevoked(tx, outbound.agentId);
      return result;
    },
  };
};
