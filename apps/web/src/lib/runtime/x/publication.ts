import { and, eq, isNotNull, ne, or, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import type { ActionIntent, ChannelAction, OutboundRow } from '@/lib/runtime/channels/types';
import { getXUserToken, markXTokenRevoked } from '@/lib/runtime/x/oauth';
import { X_POST_ACTION, xOriginalPost } from '@/lib/runtime/x/publication-input';
import { createXPost } from '@/lib/runtime/x/reply-provider';
import { X_PROVIDER } from '@/lib/runtime/x/types';
import { xPublicationSettings } from '@/lib/runtime/x/work';
import { actionIntents, outboundActions, sourceEvents, xReplyCredentials } from '@/lib/schema';

async function publicationConnection(tx: Tx, intent: ActionIntent) {
  if (!intent.runId || intent.recipients.length) return;
  if (intent.toolTargetRunId) {
    const [c] = await tx
      .select()
      .from(xReplyCredentials)
      .where(eq(xReplyCredentials.agentId, intent.agentId));
    if (
      !c ||
      c.revokedAt ||
      c.userId !== intent.payload.accountId ||
      c.connectionId !== intent.payload.connectionId
    )
      return;
    return {
      connection: c,
      source: {
        payload: {
          publicMaterial: intent.payload.publicMaterial,
          requiresReview: (await xPublicationSettings(tx, c)).mode !== 'automatic',
        },
      },
    };
  }
  const [result] = await tx
    .select({
      connection: xReplyCredentials,
      source: sourceEvents,
    })
    .from(sourceEvents)
    .innerJoin(xReplyCredentials, eq(sourceEvents.agentId, xReplyCredentials.agentId))
    .where(
      and(
        eq(sourceEvents.provider, X_PROVIDER),
        eq(sourceEvents.agentId, intent.agentId),
        eq(sourceEvents.runId, intent.runId),
      ),
    );
  if (!result) return;
  const { source, connection } = result;
  if (
    source.payload.kind !== 'publication' ||
    !source.providerEventId.startsWith('publication:') ||
    source.accountId !== connection.userId ||
    source.payload.connectionId !== connection.connectionId ||
    intent.payload.accountId !== connection.userId ||
    intent.payload.connectionId !== connection.connectionId ||
    connection.revokedAt
  )
    return;
  return result;
}

/** The dispatch transaction holds the agent lock across this check and the X write. */
async function hasPriorXPublication(
  tx: Tx,
  outbound: OutboundRow,
  accountId: string,
  body: string,
) {
  const [prior] = await tx
    .select({ id: outboundActions.id })
    .from(outboundActions)
    .innerJoin(actionIntents, eq(actionIntents.id, outboundActions.intentId))
    .where(
      and(
        eq(outboundActions.agentId, outbound.agentId),
        eq(outboundActions.actionType, X_POST_ACTION),
        eq(outboundActions.body, body),
        ne(outboundActions.id, outbound.id),
        sql`${actionIntents.payload}->>'accountId' = ${accountId}`,
        or(
          isNotNull(outboundActions.providerMessageId),
          and(
            eq(outboundActions.status, 'failed'),
            isNotNull(outboundActions.dispatchAttempt),
            sql`${outboundActions.providerResult}->>'status' IS NULL`,
          ),
          // Prefer the earlier reservation if two distinct jobs attempt the same
          // text. A worker may have crashed after X accepted the earlier request.
          and(
            eq(outboundActions.status, 'sending'),
            isNotNull(outboundActions.dispatchAttempt),
            sql`(${outboundActions.dispatchedAt}, ${outboundActions.id})
            < (${(outbound.dispatchedAt ?? outbound.createdAt).toISOString()}::timestamptz, ${outbound.id}::uuid)`,
          ),
        ),
      ),
    )
    .limit(1);
  return Boolean(prior);
}

const publicMaterialChanged = 'The approved public material changed. Request a fresh X draft.';

export async function validateXPublication(tx: Tx, intent: ActionIntent) {
  if (!xOriginalPost.safeParse(intent.payload.draft).success)
    return 'Enter an original post of up to 280 weighted characters without mentions.';
  const target = await publicationConnection(tx, intent);
  if (!target) return 'This post needs the X connection that was active when it was drafted.';
  if (!(await xPublicationSettings(tx, target.connection)).enabled)
    return 'The X publishing routine is disabled.';
  if (target.source.payload.publicMaterial !== target.connection.postPublicMaterial)
    return publicMaterialChanged;
}

export const prepareXPublication: ChannelAction['prepareDelivery'] = async (
  tx,
  outbound,
  intent,
) => {
  const target = await publicationConnection(tx, intent);
  if (!target) return { error: 'This post belongs to a different or disconnected X account.' };
  if (target.source.payload.publicMaterial !== target.connection.postPublicMaterial)
    return { error: publicMaterialChanged };
  const settings = await xPublicationSettings(tx, target.connection);
  if (!settings.enabled) return { error: 'The X publishing routine is disabled.' };
  if (
    intent.reviewStatus !== 'approved' &&
    (target.source.payload.requiresReview ||
      settings.mode !== 'automatic' ||
      (!settings.intervalHours && !settings.explicitlyEnabled))
  ) {
    return { error: 'Automatic X posting is disabled or this post requires review.' };
  }
  const draft = xOriginalPost.safeParse(outbound.body);
  if (!draft.success) return { error: 'The saved X post is invalid.' };
  if (await hasPriorXPublication(tx, outbound, target.connection.userId, draft.data))
    return {
      error: 'Identical text was already submitted or is awaiting confirmation on this X account.',
    };
  const credentials = await getXUserToken(tx, outbound.agentId, false);
  if (!credentials.token) return { error: credentials.error ?? 'The X credential is unavailable.' };
  const token = credentials.token;
  return {
    recipients: [],
    send: async (signal) => {
      const result = await createXPost(token, draft.data, signal);
      if (result.raw.status === 401) await markXTokenRevoked(tx, outbound.agentId);
      return result;
    },
  };
};
