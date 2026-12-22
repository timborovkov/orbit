import { and, desc, eq, isNotNull, ne, or, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { activeConfiguration } from '@/lib/runtime/active-configuration';
import type { ActionIntent, ChannelAction, OutboundRow } from '@/lib/runtime/channels/types';
import type { StoredAgentConfig } from '@/lib/runtime/config';
import { configuredRoutine, X_PUBLISH_ROUTINE } from '@/lib/runtime/routines/settings';
import type { OutboundProposal } from '@/lib/runtime/sessions/types';
import { type EditorialPolicy, editorialRestriction } from '@/lib/runtime/x/editorial-policy';
import { getXUserToken, markXTokenRevoked } from '@/lib/runtime/x/oauth';
import { parsePublication, X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { sendPublication } from '@/lib/runtime/x/rich-publication';
import { actionIntents, configurations, outboundActions, xReplyCredentials } from '@/lib/schema';

type Connection = typeof xReplyCredentials.$inferSelect;

/** The connected account, if this post was drafted for it. */
async function publicationConnection(tx: Tx, intent: ActionIntent) {
  if (intent.recipients.length) return;
  const [connection] = await tx
    .select()
    .from(xReplyCredentials)
    .where(eq(xReplyCredentials.agentId, intent.agentId));
  return connection &&
    !connection.revokedAt &&
    connection.userId === intent.payload.accountId &&
    connection.connectionId === intent.payload.connectionId
    ? connection
    : undefined;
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

async function publishingSettings(tx: Tx, agentId: string) {
  const [current] = await tx
    .select({ config: configurations.config })
    .from(configurations)
    .where(activeConfiguration(agentId))
    .orderBy(desc(configurations.version))
    .limit(1);
  return {
    config: current?.config,
    policy: configuredRoutine(current?.config, X_PUBLISH_ROUTINE).editorialPolicy,
  };
}

/** Approved public facts and publishing instructions are what an approval was based on. */
async function guidanceChanged(
  tx: Tx,
  intent: ActionIntent,
  connection: Connection,
  current: StoredAgentConfig | undefined,
) {
  const { publicMaterial } = intent.payload;
  if (publicMaterial !== undefined && publicMaterial !== connection.postPublicMaterial)
    return 'The approved public material changed. Request a fresh X draft.';
  const [draft] = await tx
    .select({ config: configurations.config })
    .from(configurations)
    .where(
      and(
        eq(configurations.agentId, intent.agentId),
        sql`${configurations.id} = coalesce(
          (select configuration_id from agent_sessions where id = ${intent.sessionId}),
          (select configuration_id from simulation_runs where id = ${intent.runId}))`,
      ),
    );
  const effective = (config: StoredAgentConfig) =>
    configuredRoutine(config, X_PUBLISH_ROUTINE).publishingInstructions ||
    config.instructions ||
    '';
  if (draft && current && effective(draft.config) !== effective(current))
    return 'The publishing instructions changed. Request a fresh X draft.';
}

function unavailableFormat(
  format: NonNullable<ReturnType<typeof parsePublication>>['format'],
  policy: EditorialPolicy | undefined,
  connection: Connection,
) {
  if (format === 'text') return;
  if (
    !policy?.formats?.includes(format) ||
    !connection.oauthScopes.includes('tweet.write') ||
    (format === 'long' &&
      !['Premium', 'PremiumPlus'].includes(connection.subscriptionType ?? '')) ||
    (format === 'image' && !connection.oauthScopes.includes('media.write'))
  )
    return 'This format is disabled or the connected account lacks the required access.';
}

export async function validateXPublication(tx: Tx, intent: ActionIntent) {
  const draft = parsePublication(intent.payload.draft, intent.payload.richDraft === true);
  if (!draft) return 'Enter a valid X draft within the selected format’s length limit.';
  const connection = await publicationConnection(tx, intent);
  if (!connection) return 'This post needs the X connection that was active when it was drafted.';
  const { policy, config } = await publishingSettings(tx, intent.agentId);
  return (
    unavailableFormat(draft.format, policy, connection) ??
    (await guidanceChanged(tx, intent, connection, config))
  );
}

export const prepareXPublication: ChannelAction['prepareDelivery'] = async (
  tx,
  outbound,
  intent,
) => {
  const connection = await publicationConnection(tx, intent);
  if (!connection) return { error: 'This post belongs to a different or disconnected X account.' };
  const { policy, config } = await publishingSettings(tx, intent.agentId);
  const changed = await guidanceChanged(tx, intent, connection, config);
  if (changed) return { error: changed };
  if (policy) {
    const activityAt =
      sql<Date>`coalesce(${outboundActions.threadStartedAt}, ${outboundActions.dispatchedAt})`.mapWith(
        outboundActions.dispatchedAt,
      );
    const recent = await tx
      .select({ at: activityAt })
      .from(outboundActions)
      .innerJoin(actionIntents, eq(actionIntents.id, outboundActions.intentId))
      .where(
        and(
          eq(outboundActions.agentId, outbound.agentId),
          eq(outboundActions.actionType, X_POST_ACTION),
          ne(outboundActions.id, outbound.id),
          sql`${actionIntents.payload}->>'accountId' = ${connection.userId}`,
          sql`${activityAt} >= now() - interval '8 days'`,
          or(
            isNotNull(outboundActions.threadStartedAt),
            eq(outboundActions.status, 'sent'),
            eq(outboundActions.status, 'sending'),
            and(
              eq(outboundActions.status, 'failed'),
              isNotNull(outboundActions.dispatchAttempt),
              sql`${outboundActions.providerResult}->>'status' IS NULL`,
            ),
          ),
        ),
      );
    const reason = editorialRestriction(
      policy,
      recent.flatMap(({ at }) => (at ? [at] : [])),
      new Date(),
    );
    if (reason) return { error: reason, deferUntil: new Date(Date.now() + 15 * 60000) };
  }
  const draft = parsePublication(outbound.body, intent.payload.richDraft === true);
  if (!draft) return { error: 'The saved X post is invalid.' };
  const formatError = unavailableFormat(draft.format, policy, connection);
  if (formatError) return { error: formatError };
  if (await hasPriorXPublication(tx, outbound, connection.userId, outbound.body))
    return {
      error: 'Identical text was already submitted or is awaiting confirmation on this X account.',
    };
  const credentials = await getXUserToken(tx, outbound.agentId, false);
  if (!credentials.token) return { error: credentials.error ?? 'The X credential is unavailable.' };
  const token = credentials.token;
  return {
    recipients: [],
    send: async (signal) => {
      const result = await sendPublication(
        draft,
        token,
        connection.userId,
        outbound.threadPostIds,
        signal,
      );
      if (result.raw.status === 401) await markXTokenRevoked(tx, outbound.agentId);
      return result;
    },
  };
};

/** An original post for the connected account. The caller holds the agent lock. */
export async function proposeXPublication(
  tx: Tx,
  agentId: string,
  text: string,
): Promise<OutboundProposal | { error: string }> {
  const [connection] = await tx
    .select()
    .from(xReplyCredentials)
    .where(eq(xReplyCredentials.agentId, agentId));
  if (!connection || connection.revokedAt)
    return { error: 'An administrator must connect or reconnect X.' };
  const draft = parsePublication(text, true);
  if (!draft)
    return {
      error:
        'This is not a valid post. Keep to the described formats and their length, without @mentions.',
    };
  const { policy } = await publishingSettings(tx, agentId);
  const unavailable = unavailableFormat(draft.format, policy, connection);
  if (unavailable) return { error: unavailable };
  return {
    candidate: {
      type: X_POST_ACTION,
      recipients: [],
      payload: {
        draft: text.trim(),
        richDraft: true,
        accountId: connection.userId,
        connectionId: connection.connectionId,
        publicMaterial: connection.postPublicMaterial,
      },
    },
  };
}
