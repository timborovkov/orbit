import { and, desc, eq, isNotNull, ne, or, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { activeConfiguration } from '@/lib/runtime/active-configuration';
import type { ActionIntent, ChannelAction, OutboundRow } from '@/lib/runtime/channels/types';
import { configuredRoutine, X_PUBLISH_ROUTINE } from '@/lib/runtime/routines/settings';
import { editorialRestriction } from '@/lib/runtime/x/editorial-policy';
import { getXUserToken, markXTokenRevoked } from '@/lib/runtime/x/oauth';
import { parsePublication, X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { sendPublication } from '@/lib/runtime/x/rich-publication';
import { X_PROVIDER } from '@/lib/runtime/x/types';
import { xPublicationSettings } from '@/lib/runtime/x/work';
import {
  actionIntents,
  configurations,
  outboundActions,
  runs,
  sourceEvents,
  xReplyCredentials,
} from '@/lib/schema';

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

const publishingInstructionsChanged =
  'The publishing instructions changed. Request a fresh X draft.';

async function guidanceChanged(tx: Tx, intent: ActionIntent) {
  if (!intent.runId) return false;
  const [[draft], [current]] = await Promise.all([
    tx
      .select({ config: configurations.config })
      .from(runs)
      .innerJoin(
        configurations,
        and(eq(configurations.id, runs.configurationId), eq(configurations.agentId, runs.agentId)),
      )
      .where(and(eq(runs.id, intent.runId), eq(runs.agentId, intent.agentId))),
    tx
      .select({ config: configurations.config })
      .from(configurations)
      .where(activeConfiguration(intent.agentId))
      .orderBy(desc(configurations.version))
      .limit(1),
  ]);
  const effective = (config: typeof configurations.$inferSelect.config) =>
    configuredRoutine(config, X_PUBLISH_ROUTINE).publishingInstructions ||
    config.instructions ||
    '';
  return Boolean(draft && current && effective(draft.config) !== effective(current.config));
}

function unavailableFormat(
  format: NonNullable<ReturnType<typeof parsePublication>>['format'],
  settings: Awaited<ReturnType<typeof xPublicationSettings>>,
  connection: typeof xReplyCredentials.$inferSelect,
) {
  if (format === 'text') return;
  if (
    !settings.editorialPolicy?.formats?.includes(format) ||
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
  const target = await publicationConnection(tx, intent);
  if (!target) return 'This post needs the X connection that was active when it was drafted.';
  const settings = await xPublicationSettings(tx, target.connection);
  if (!settings.enabled) return 'The X publishing routine is disabled.';
  const formatError = unavailableFormat(draft.format, settings, target.connection);
  if (formatError) return formatError;
  if (target.source.payload.publicMaterial !== target.connection.postPublicMaterial)
    return publicMaterialChanged;
  if (await guidanceChanged(tx, intent)) return publishingInstructionsChanged;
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
  if (await guidanceChanged(tx, intent)) return { error: publishingInstructionsChanged };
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
  if (settings.editorialPolicy) {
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
          sql`${actionIntents.payload}->>'accountId' = ${target.connection.userId}`,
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
      settings.editorialPolicy,
      recent.flatMap(({ at }) => (at ? [at] : [])),
      new Date(),
    );
    if (reason) return { error: reason, deferUntil: new Date(Date.now() + 15 * 60000) };
  }
  const draft = parsePublication(outbound.body, intent.payload.richDraft === true);
  if (!draft) return { error: 'The saved X post is invalid.' };
  const formatError = unavailableFormat(draft.format, settings, target.connection);
  if (formatError) return { error: formatError };
  if (await hasPriorXPublication(tx, outbound, target.connection.userId, outbound.body))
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
        target.connection.userId,
        outbound.threadPostIds,
        signal,
      );
      if (result.raw.status === 401) await markXTokenRevoked(tx, outbound.agentId);
      return result;
    },
  };
};
