import { and, eq } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import type { ActionIntent, ChannelAction } from '@/lib/runtime/channels/types';
import { getXUserToken, markXTokenRevoked } from '@/lib/runtime/x/oauth';
import { xOriginalPost } from '@/lib/runtime/x/publication-input';
import { createXPost } from '@/lib/runtime/x/reply-provider';
import { X_PROVIDER } from '@/lib/runtime/x/types';
import { sourceEvents, xReplyCredentials } from '@/lib/schema';

async function publicationConnection(tx: Tx, intent: ActionIntent) {
  if (!intent.runId || intent.recipients.length) return;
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

export async function validateXPublication(tx: Tx, intent: ActionIntent) {
  if (!xOriginalPost.safeParse(intent.payload.draft).success)
    return 'Enter an original post of 1 to 280 characters without mentions.';
  if (!(await publicationConnection(tx, intent)))
    return 'This post needs the X connection that was active when it was drafted.';
}

export const prepareXPublication: ChannelAction['prepareDelivery'] = async (
  tx,
  outbound,
  intent,
) => {
  const target = await publicationConnection(tx, intent);
  if (!target) return { error: 'This post belongs to a different or disconnected X account.' };
  if (
    intent.reviewStatus !== 'approved' &&
    (target.source.payload.requiresReview ||
      !target.connection.postAutomatic ||
      !target.connection.postIntervalHours)
  ) {
    return { error: 'Automatic X posting is disabled or this post requires review.' };
  }
  const draft = xOriginalPost.safeParse(outbound.body);
  if (!draft.success) return { error: 'The saved X post is invalid.' };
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
