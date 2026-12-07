import { activeConfiguration } from '@/lib/runtime/active-configuration';
import 'server-only';

import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { cookies } from 'next/headers';

import { and, desc, eq, gt, sql } from 'drizzle-orm';

import { getAdminEmailForSession, requireAdmin } from '@/lib/auth';
import { db, type Tx } from '@/lib/db';
import { env } from '@/lib/env';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import {
  activeRoutineSetting,
  configuredRoutine,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { decryptSecret, encryptSecret } from '@/lib/runtime/secrets';
import {
  exchangeXToken,
  xAuthorizationUrl,
  xOAuthConfig,
  xTokenValues,
} from '@/lib/runtime/x/oauth';
import type { xPublishingSettings } from '@/lib/runtime/x/publication-input';
import { identifyXReplyAccount } from '@/lib/runtime/x/reply-provider';
import { cancelXWork, previewXPublication, scheduleXWork } from '@/lib/runtime/x/work';
import { agents, audit, configurations, xOAuthAttempts, xReplyCredentials } from '@/lib/schema';
import { lockConfiguration, saveNextConfiguration } from '@/lib/server/workspace-mutations';

const hash = (text: string) => createHash('sha256').update(text).digest('base64url');

const callbackCookie = 'orbit-x-oauth';
const callbackPath = '/api/x/oauth/callback';

function callbackCookieOptions() {
  return {
    httpOnly: true,
    secure: new URL(env().APP_URL).protocol === 'https:',
    sameSite: 'lax' as const,
    path: callbackPath,
  };
}

export async function getXOAuthCallbackAdmin(state: string) {
  const jar = await cookies();
  const value = jar.get(callbackCookie)?.value;
  if (!value) return null;
  let session: string;
  try {
    session = decryptSecret(`x-oauth-browser:${state}`, value).slice(1);
  } catch {
    return null;
  }
  jar.set(callbackCookie, '', { ...callbackCookieOptions(), maxAge: 0 });
  const actor = await getAdminEmailForSession(session || undefined);
  return actor && { actor, binding: hash(JSON.stringify([actor, session])) };
}

export async function getXReplyConnection(
  agentId: string,
  oauthStatus?: 'connected' | 'cancelled' | 'failed',
) {
  await requireAdmin();
  const [[agent], [connection]] = await Promise.all([
    db()
      .select({ manualXReplyReview: agents.manualXReplyReview })
      .from(agents)
      .where(eq(agents.id, agentId)),
    db()
      .select({
        routineMinVersion: xReplyCredentials.routineMinVersion,
        dmEnabledAt: xReplyCredentials.dmEnabledAt,
        dmReplyMode: xReplyCredentials.dmReplyMode,
        dmPollResult: xReplyCredentials.dmPollResult,
        dmPolledAt: xReplyCredentials.dmPolledAt,
        subscriptionType: xReplyCredentials.subscriptionType,
        trendSnapshot: xReplyCredentials.trendSnapshot,
        engagementAccess: xReplyCredentials.engagementAccess,
        publishScope: sql<boolean>`${xReplyCredentials.oauthScopes} @> ARRAY['tweet.write']::text[]`,
        mediaScope: sql<boolean>`${xReplyCredentials.oauthScopes} @> ARRAY['media.write']::text[]`,
        followScopes: sql<boolean>`${xReplyCredentials.oauthScopes} @> ARRAY['follows.read','follows.write']::text[]`,
        dmScopes: sql<boolean>`${xReplyCredentials.oauthScopes} @> ARRAY['dm.read','dm.write']::text[]`,
        username: xReplyCredentials.username,
        expiresAt: xReplyCredentials.expiresAt,
        revokedAt: xReplyCredentials.revokedAt,
        aiReplyApprovedAt: xReplyCredentials.aiReplyApprovedAt,
        mentionsEnabled: xReplyCredentials.mentionsEnabled,
        mentionsPolledAt: xReplyCredentials.mentionsPolledAt,
        ownRepliesPollResult: xReplyCredentials.ownRepliesPollResult,
        ownRepliesPolledAt: xReplyCredentials.ownRepliesPolledAt,
        mentionsPollResult: xReplyCredentials.mentionsPollResult,
        postAutomatic: xReplyCredentials.postAutomatic,
        postIntervalHours: xReplyCredentials.postIntervalHours,
        postPublicMaterial: xReplyCredentials.postPublicMaterial,
        connectionId: xReplyCredentials.connectionId,
      })
      .from(xReplyCredentials)
      .where(eq(xReplyCredentials.agentId, agentId)),
  ]);
  const connectionHealth = connection?.revokedAt
    ? 'Reconnect required'
    : connection?.expiresAt
      ? connection.expiresAt.getTime() <= Date.now()
        ? 'Access token expired. Orbit will try to refresh it.'
        : 'OAuth connected'
      : 'User token connected';
  const [latest] = connection
    ? await db()
        .select({ config: configurations.config, version: configurations.version })
        .from(configurations)
        .where(activeConfiguration(agentId))
        .orderBy(desc(configurations.version))
        .limit(1)
    : [];
  const publishing = activeRoutineSetting(
    latest?.config,
    X_PUBLISH_ROUTINE,
    latest?.version ?? 0,
    connection?.routineMinVersion ?? 1,
  );
  const replies = activeRoutineSetting(
    latest?.config,
    X_REPLY_ROUTINE,
    latest?.version ?? 0,
    connection?.routineMinVersion ?? 1,
  );
  return {
    connection: connection
      ? {
          ...connection,
          trendSnapshot: connection.trendSnapshot
            ? {
                ...connection.trendSnapshot,
                signals: connection.trendSnapshot.signals.filter(
                  (s) => Date.parse(s.expiresAt) > Date.now(),
                ),
              }
            : null,
          following: configuredRoutine(latest?.config, 'x.following'),
          mentionsEnabled:
            (replies.enabled ?? connection.mentionsEnabled) && replies.mode !== 'disabled',
          postAutomatic:
            publishing.mode === undefined
              ? connection.postAutomatic
              : publishing.mode === 'automatic',
          postIntervalHours:
            publishing.intervalHours === undefined
              ? connection.postIntervalHours
              : publishing.intervalHours,
        }
      : null,
    connectionHealth,
    manualXReplyReview: agent?.manualXReplyReview ?? false,
    oauthConfigured: Boolean(xOAuthConfig()),
    oauthStatus,
  };
}

async function saveConnection(
  tx: Tx,
  agentId: string,
  name: string,
  actor: string,
  account: { id: string; username: string; subscription_type?: string },
  credentials: ReturnType<typeof xTokenValues>,
) {
  const [current] = await tx
    .select()
    .from(xReplyCredentials)
    .where(eq(xReplyCredentials.agentId, agentId));
  const sameAccount = current?.userId === account.id;
  if (current && !sameAccount) await cancelXWork(tx, agentId, name, actor);
  const values = {
    ...credentials,
    connectionId: sameAccount ? current.connectionId : randomUUID(),
    ...(sameAccount
      ? {}
      : {
          trendSnapshot: null,
          engagementAccess: {},
          dmEnabledAt: null,
          dmAutomaticSince: null,
          dmReplyMode: 'disabled' as const,
          dmRepliesSince: null,
          dmPageToken: null,
          dmWatermark: null,
          dmHighWater: null,
          dmPolledAt: null,
          dmPollResult: null,
          mentionsEnabled: false,
          mentionsSinceId: null,
          mentionsPageToken: null,
          mentionsHighWaterId: null,
          mentionsPolledAt: null,
          mentionsPollResult: null,
          ownRepliesSinceId: null,
          ownRepliesUntilId: null,
          ownRepliesHighWaterId: null,
          ownRepliesPollResult: null,
          ownRepliesPolledAt: null,
          postIntervalHours: null,
          postAutomatic: false,
          postPublicMaterial: '',
        }),
    subscriptionType: account.subscription_type ?? null,
    userId: account.id,
    username: account.username,
    aiReplyApprovedAt: sameAccount ? current.aiReplyApprovedAt : null,
    aiReplyApprovedBy: sameAccount ? current.aiReplyApprovedBy : null,
  };
  await tx
    .insert(xReplyCredentials)
    .values({ agentId, ...values })
    .onConflictDoUpdate({ target: xReplyCredentials.agentId, set: values });
  if (!sameAccount) {
    const current = await lockConfiguration(tx, agentId);
    // A pin can outlive the account that authorized its publishing routines.
    if (current)
      await tx
        .update(xReplyCredentials)
        .set({ routineMinVersion: current.version + 1 })
        .where(eq(xReplyCredentials.agentId, agentId));
    const settings = current?.config.routines;
    const publishing = settings?.[X_PUBLISH_ROUTINE];
    const replies = settings?.[X_REPLY_ROUTINE];
    if (
      current &&
      settings &&
      (publishing?.enabled !== undefined || replies?.enabled !== undefined)
    ) {
      await saveNextConfiguration(tx, actor, current, {
        ...current.config,
        routines: {
          ...settings,
          [X_PUBLISH_ROUTINE]: {
            ...settings[X_PUBLISH_ROUTINE],
            enabled: false,
            intervalHours: null,
            mode: 'approval',
          },
          [X_REPLY_ROUTINE]: { ...settings[X_REPLY_ROUTINE], enabled: false, mode: 'approval' },
        },
      });
    }
  }
  await tx.delete(xOAuthAttempts).where(eq(xOAuthAttempts.agentId, agentId));
  await tx
    .insert(audit)
    .values({ actor, action: `Connected X account @${account.username} for ${name}` });
}

const xConnectionChanged = 'The X connection has changed. Reload these settings.';

async function matchesXConnection(tx: Tx, agentId: string, expectedConnectionId: string | null) {
  const [connection] = await tx
    .select({ id: xReplyCredentials.connectionId })
    .from(xReplyCredentials)
    .where(eq(xReplyCredentials.agentId, agentId));
  return (connection?.id ?? null) === expectedConnectionId;
}

export async function connectXReplyAccount(
  actor: string,
  agentId: string,
  token: string,
  expectedConnectionId: string | null,
) {
  const { account, error } = await identifyXReplyAccount(token);
  if (!account) return { error };
  try {
    return await db().transaction(async (tx) => {
      const agent = await lockApprovalAgent(tx, agentId);
      if (!agent) return { error: 'Agent not found.' };
      if (!(await matchesXConnection(tx, agentId, expectedConnectionId)))
        return { error: xConnectionChanged };
      await saveConnection(tx, agentId, agent.name, actor, account, xTokenValues(agentId, token));
      return { message: 'X account connected.' };
    });
  } catch {
    return {
      error:
        'The X connection could not be saved. Check encryption and whether this account is already assigned.',
    };
  }
}

export async function startXOAuth(
  actor: string,
  agentId: string,
  expectedConnectionId: string | null,
) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');

  const jar = await cookies();
  const session = jar.get('orbit-session')?.value ?? '';
  const browserProof = encryptSecret(`x-oauth-browser:${state}`, ':' + session);
  const values = {
    stateHash: hash(state),
    encryptedVerifier: encryptSecret(`x-oauth:${agentId}`, verifier),
    adminBinding: hash(JSON.stringify([actor, session])),
    expiresAt: new Date(Date.now() + 10 * 60_000),
  };
  const result = await db().transaction(async (tx) => {
    if (!(await lockApprovalAgent(tx, agentId))) return { error: 'Agent not found.' };
    if (!(await matchesXConnection(tx, agentId, expectedConnectionId)))
      return { error: xConnectionChanged };
    const [[connection], [latest]] = await Promise.all([
      tx
        .select({ enabled: xReplyCredentials.dmEnabledAt })
        .from(xReplyCredentials)
        .where(eq(xReplyCredentials.agentId, agentId)),
      tx
        .select({ config: configurations.config })
        .from(configurations)
        .where(activeConfiguration(agentId))
        .orderBy(desc(configurations.version))
        .limit(1),
    ]);
    const url = xAuthorizationUrl(
      state,
      hash(verifier),
      Boolean(connection?.enabled),
      configuredRoutine(latest?.config, 'x.following').enabled,
    );
    if (!url) return { error: 'X OAuth is unavailable.' };
    await tx
      .insert(xOAuthAttempts)
      .values({ agentId, ...values })
      .onConflictDoUpdate({ target: xOAuthAttempts.agentId, set: values });
    return { url };
  });
  if (result.url)
    jar.set(callbackCookie, browserProof, { ...callbackCookieOptions(), maxAge: 600 });
  return result;
}

export async function finishXOAuth(
  actor: string,
  binding: string,
  state: string,
  code: string | null,
) {
  const filter = and(
    eq(xOAuthAttempts.stateHash, hash(state)),
    eq(xOAuthAttempts.adminBinding, binding),
    gt(xOAuthAttempts.expiresAt, new Date()),
  );
  const [pending] = await db()
    .select({ agentId: xOAuthAttempts.agentId })
    .from(xOAuthAttempts)
    .where(filter);
  if (!pending) return null;
  const { agentId } = pending;
  try {
    return await db().transaction(async (tx) => {
      const agent = await lockApprovalAgent(tx, agentId);
      if (!agent) return null;
      const [attempt] = await tx.delete(xOAuthAttempts).where(filter).returning();
      if (!attempt) return null;
      if (!code) return { agentId, status: 'cancelled' };
      const verifier = decryptSecret(`x-oauth:${agentId}`, attempt.encryptedVerifier);
      const { tokens } = await exchangeXToken({ code, verifier });
      if (!tokens) return { agentId, status: 'failed' };
      const { account } = await identifyXReplyAccount(tokens.access_token);
      if (!account) return { agentId, status: 'failed' };
      await saveConnection(
        tx,
        agentId,
        agent.name,
        actor,
        account,
        xTokenValues(agentId, tokens.access_token, tokens),
      );
      return { agentId, status: 'connected' };
    });
  } catch {
    await db().delete(xOAuthAttempts).where(filter);
    return { agentId, status: 'failed' };
  }
}

export async function recordXReplyApproval(
  actor: string,
  agentId: string,
  connectionId: string,
  approved: boolean,
) {
  return db().transaction(async (tx) => {
    const agent = await lockApprovalAgent(tx, agentId);
    if (!agent) return { error: 'Agent not found.' };
    const [connection] = await tx
      .update(xReplyCredentials)
      .set({
        aiReplyApprovedAt: approved ? new Date() : null,
        aiReplyApprovedBy: approved ? actor : null,
      })
      .where(
        and(
          eq(xReplyCredentials.agentId, agentId),
          eq(xReplyCredentials.connectionId, connectionId),
        ),
      )
      .returning({ username: xReplyCredentials.username });
    if (!connection) return { error: 'Connect an X account first.' };
    await tx.insert(audit).values({
      actor,
      action: `${approved ? 'Confirmed prior written' : 'Removed confirmation of'} X AI reply approval for @${connection.username}`,
    });
    return { message: approved ? 'X approval recorded.' : 'X approval confirmation removed.' };
  });
}

export async function disconnectXReplyAccount(
  actor: string,
  agentId: string,
  connectionId: string,
) {
  return db().transaction(async (tx) => {
    const agent = await lockApprovalAgent(tx, agentId);
    if (!agent) return { error: 'Agent not found.' };
    if (!(await matchesXConnection(tx, agentId, connectionId)))
      return { error: xConnectionChanged };
    await tx.delete(xOAuthAttempts).where(eq(xOAuthAttempts.agentId, agentId));
    await cancelXWork(tx, agentId, agent.name, actor);
    await tx.delete(xReplyCredentials).where(eq(xReplyCredentials.agentId, agentId));
    await tx
      .insert(audit)
      .values({ actor, action: `Disconnected the X account for ${agent.name}` });
    return { message: 'X account disconnected.' };
  });
}

export async function saveXPublishingSettings(
  actor: string,
  agentId: string,
  connectionId: string,
  settings: typeof xPublishingSettings._output,
) {
  return db().transaction(async (tx) => {
    const agent = await lockApprovalAgent(tx, agentId);
    if (!agent) return { error: 'Agent not found.' };
    const [connection] = await tx
      .update(xReplyCredentials)
      .set(settings)
      .where(
        and(
          eq(xReplyCredentials.agentId, agentId),
          eq(xReplyCredentials.connectionId, connectionId),
        ),
      )
      .returning({ username: xReplyCredentials.username });
    if (!connection) return { error: xConnectionChanged };
    const current = await lockConfiguration(tx, agentId);
    const routines = current?.config.routines;
    if (current && routines && (routines[X_PUBLISH_ROUTINE] || routines[X_REPLY_ROUTINE])) {
      await saveNextConfiguration(tx, actor, current, {
        ...current.config,
        routines: {
          ...routines,
          ...(routines[X_PUBLISH_ROUTINE]
            ? {
                [X_PUBLISH_ROUTINE]: {
                  ...routines[X_PUBLISH_ROUTINE],
                  enabled:
                    routines[X_PUBLISH_ROUTINE]?.intervalHours === settings.postIntervalHours
                      ? routines[X_PUBLISH_ROUTINE]?.enabled
                      : Boolean(settings.postIntervalHours),
                  intervalHours: settings.postIntervalHours,
                  mode: settings.postAutomatic
                    ? 'automatic'
                    : routines[X_PUBLISH_ROUTINE]?.mode === 'disabled'
                      ? 'disabled'
                      : 'approval',
                },
              }
            : {}),
          ...(routines[X_REPLY_ROUTINE]
            ? {
                [X_REPLY_ROUTINE]: {
                  ...routines[X_REPLY_ROUTINE],
                  enabled: settings.mentionsEnabled,
                },
              }
            : {}),
        },
      });
    }
    if (canAcceptBackgroundWork(agent.lifecycle)) await scheduleXWork(tx, agentId, true);
    await tx
      .insert(audit)
      .values({ actor, action: `Updated X publishing and mentions for @${connection.username}` });
    return { message: 'X settings saved.' };
  });
}

export async function queueXPublicationPreview(agentId: string, connectionId: string) {
  return db().transaction((tx) => previewXPublication(tx, agentId, connectionId));
}
