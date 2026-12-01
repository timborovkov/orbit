import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import type { Tx } from '@/lib/db';
import type { ChannelAction } from '@/lib/runtime/channels/types';
import { RetryableInfrastructureError } from '@/lib/runtime/errors';
import { decryptSecret, encryptSecret } from '@/lib/runtime/secrets';
import { xRetryAt } from '@/lib/runtime/x/reply-provider';
import { actionIntents, xReplyCredentials } from '@/lib/schema';

const scopes = ['tweet.read', 'tweet.write', 'users.read', 'offline.access'];
const tokenResponse = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().int().positive().max(86400),
  scope: z.string(),
});

export function xOAuthConfig() {
  const { X_OAUTH_CLIENT_ID, X_OAUTH_CLIENT_SECRET } = process.env;
  return X_OAUTH_CLIENT_ID && X_OAUTH_CLIENT_SECRET
    ? { clientId: X_OAUTH_CLIENT_ID, clientSecret: X_OAUTH_CLIENT_SECRET }
    : null;
}

function callbackUri() {
  const appUrl = process.env.APP_URL;
  return appUrl ? new URL('/api/x/oauth/callback', appUrl).href : null;
}

export function xAuthorizationUrl(
  state: string,
  challenge: string,
  includeDms = false,
  includeFollows = false,
) {
  const app = xOAuthConfig();
  const redirectUri = callbackUri();
  if (!app || !redirectUri) return null;
  const url = new URL('https://x.com/i/oauth2/authorize');
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: app.clientId,
    redirect_uri: redirectUri,
    scope: [
      ...scopes,
      'media.write',
      ...(includeDms ? ['dm.read', 'dm.write'] : []),
      ...(includeFollows ? ['follows.read', 'follows.write'] : []),
    ].join(' '),
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  return url;
}

export async function exchangeXToken(
  grant: { code: string; verifier: string } | { refreshToken: string },
  fetchImpl: typeof fetch = fetch,
) {
  const app = xOAuthConfig();
  if (!app) return { error: 'X OAuth is unavailable.' };
  const redirectUri = 'code' in grant ? callbackUri() : null;
  if ('code' in grant && !redirectUri) return { error: 'X OAuth callback is unavailable.' };
  const body = new URLSearchParams(
    'code' in grant
      ? {
          grant_type: 'authorization_code',
          code: grant.code,
          code_verifier: grant.verifier,
          redirect_uri: redirectUri ?? '',
        }
      : { grant_type: 'refresh_token', refresh_token: grant.refreshToken },
  );
  try {
    const response = await fetchImpl('https://api.x.com/2/oauth2/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(app.clientId + ':' + app.clientSecret).toString('base64')}`,
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 429 || response.status >= 500) {
      return {
        error:
          response.status === 429
            ? 'X rate-limited the token exchange.'
            : 'X token endpoint is temporarily unavailable.',
        retryable: true,
        retryAt: xRetryAt(response),
      };
    }
    const raw: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const rejected = z.object({ error: z.string() }).safeParse(raw);
      return {
        error: 'X did not authorize the token exchange.',
        revoked:
          response.status === 400 && rejected.success && rejected.data.error === 'invalid_grant',
      };
    }
    const parsed = tokenResponse.safeParse(raw);
    if (!parsed.success || !scopes.every((scope) => parsed.data.scope.split(' ').includes(scope))) {
      return {
        error: 'X did not return the required account permissions.',
        rotationUnconfirmed: true,
      };
    }
    return { tokens: parsed.data };
  } catch {
    return {
      error: 'X token rotation could not be confirmed. Reconnect the X account.',
      rotationUnconfirmed: true,
    };
  }
}

export function xReplySecretSubject(agentId: string) {
  return `x-reply:${agentId}`;
}

export function xTokenValues(
  agentId: string,
  token: string,
  oauth?: z.infer<typeof tokenResponse>,
) {
  const subject = xReplySecretSubject(agentId);
  return {
    encryptedToken: encryptSecret(subject, token),
    encryptedRefreshToken: oauth ? encryptSecret(subject + ':refresh', oauth.refresh_token) : null,
    expiresAt: oauth ? new Date(Date.now() + oauth.expires_in * 1000) : null,
    oauthScopes: oauth?.scope.split(' ') ?? [],
    revokedAt: null,
  };
}

export async function getXUserToken(tx: Tx, agentId: string, refresh = true) {
  const [connection] = await tx
    .select()
    .from(xReplyCredentials)
    .where(eq(xReplyCredentials.agentId, agentId))
    .for('update');
  if (!connection || connection.revokedAt) return { error: 'Connect or reconnect the X account.' };
  const subject = xReplySecretSubject(agentId);
  try {
    if (
      !connection.expiresAt ||
      connection.expiresAt.getTime() > Date.now() + (refresh ? 60_000 : 0)
    ) {
      return { connection, token: decryptSecret(subject, connection.encryptedToken) };
    }
    if (!refresh || !connection.encryptedRefreshToken)
      return { error: 'Reconnect the expired X account.' };
    const result = await exchangeXToken({
      refreshToken: decryptSecret(subject + ':refresh', connection.encryptedRefreshToken),
    });
    if (!result.tokens) {
      if (result.revoked || result.rotationUnconfirmed)
        await tx
          .update(xReplyCredentials)
          .set({ revokedAt: new Date() })
          .where(eq(xReplyCredentials.agentId, agentId));
      return { error: result.error, retryable: result.retryable, retryAt: result.retryAt };
    }
    const rotated = xTokenValues(agentId, result.tokens.access_token, result.tokens);
    await tx.update(xReplyCredentials).set(rotated).where(eq(xReplyCredentials.agentId, agentId));
    return { connection: { ...connection, ...rotated }, token: result.tokens.access_token };
  } catch {
    return { error: 'The X credentials could not be read.' };
  }
}

export async function markXTokenRevoked(tx: Tx, agentId: string) {
  await tx
    .update(xReplyCredentials)
    .set({ revokedAt: new Date() })
    .where(eq(xReplyCredentials.agentId, agentId));
}

export const refreshXOutboundCredential: NonNullable<ChannelAction['refreshCredentials']> = async (
  tx,
  outbound,
) => {
  const [binding] = await tx
    .select({
      payload: actionIntents.payload,
      userId: xReplyCredentials.userId,
      connectionId: xReplyCredentials.connectionId,
    })
    .from(actionIntents)
    .innerJoin(xReplyCredentials, eq(xReplyCredentials.agentId, actionIntents.agentId))
    .where(
      and(eq(actionIntents.id, outbound.intentId), eq(actionIntents.agentId, outbound.agentId)),
    );
  if (
    !binding ||
    (binding.payload.accountId ?? binding.payload.xUserId) !== binding.userId ||
    (binding.payload.connectionId !== undefined &&
      binding.payload.connectionId !== binding.connectionId)
  )
    return;
  const credential = await getXUserToken(tx, outbound.agentId);
  if (credential.retryable)
    throw new RetryableInfrastructureError(
      credential.error ?? 'X rate-limited the token refresh.',
      credential.retryAt,
    );
};
