import 'server-only';

import { and, eq, isNull, lt, sql } from 'drizzle-orm';

import { db } from '@/lib/db';
import {
  isOAuthRefreshToken,
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_ACCESS_TOKEN_SECONDS,
  OAUTH_REFRESH_TOKEN_PREFIX,
  OAUTH_REFRESH_TOKEN_SECONDS,
  refreshScope,
  verifyPkceS256,
} from '@/lib/oauth';
import type { Scope } from '@/lib/principal';
import { oauthClients, oauthCodes, oauthGrants, oauthTokens } from '@/lib/schema';
import { revokeGrantWith } from '@/lib/server/oauth/grants';
import { generateSecret, hashSecret } from '@/lib/server/oauth/secrets';

type Tx = Parameters<Parameters<ReturnType<typeof db>['transaction']>[0]>[0];

type TokenResponse = {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: Scope;
};

type TokenResult =
  | { ok: true; body: TokenResponse }
  | { ok: false; status: 400 | 401 | 429; error: string; description: string };

const failure = (
  error: string,
  description: string,
  status: 400 | 401 | 429 = 400,
): TokenResult => ({ ok: false, status, error, description });

async function clientExists(clientId: string) {
  const [row] = await db()
    .select({ clientId: oauthClients.clientId })
    .from(oauthClients)
    .where(eq(oauthClients.clientId, clientId));
  return Boolean(row);
}

/** Token endpoint requests per grant per fixed one-minute window. */
const OAUTH_TOKEN_REQUESTS_PER_MINUTE = 30;

/**
 * Counts a token request in its grant's own token window, apart from the
 * grant's API requests. Only a caller holding a valid code or refresh token
 * reaches this, so knowing a public client_id is not enough to exhaust it.
 * Callers run the reuse checks first, so a limit never hides a stolen token.
 */
async function admitGrant(tx: Tx, grantId: string) {
  const restart = sql`${oauthGrants.tokenWindowStart} < now() - interval '1 minute'`;
  const [row] = await tx
    .update(oauthGrants)
    .set({
      tokenWindowRequests: sql`CASE WHEN ${restart} THEN 1 ELSE ${oauthGrants.tokenWindowRequests} + 1 END`,
      tokenWindowStart: sql`CASE WHEN ${restart} THEN now() ELSE ${oauthGrants.tokenWindowStart} END`,
    })
    .where(eq(oauthGrants.id, grantId))
    .returning({ requests: oauthGrants.tokenWindowRequests });
  return (row?.requests ?? 0) <= OAUTH_TOKEN_REQUESTS_PER_MINUTE
    ? null
    : failure('temporarily_unavailable', 'Rate limit exceeded; retry in a minute.', 429);
}

/**
 * `scope` is the access token's: a refresh may ask for less than the grant. The refresh token
 * always keeps the grant's scope (RFC 6749 §6), so a later refresh can ask for it again.
 */
async function issueTokens(tx: Tx, grantId: string, scope: Scope): Promise<TokenResponse> {
  const accessToken = generateSecret(OAUTH_ACCESS_TOKEN_PREFIX);
  const refreshToken = generateSecret(OAUTH_REFRESH_TOKEN_PREFIX);
  await tx.insert(oauthTokens).values([
    {
      tokenHash: hashSecret(accessToken),
      grantId,
      kind: 'access',
      scope,
      expiresAt: sql`now() + make_interval(secs => ${OAUTH_ACCESS_TOKEN_SECONDS})`,
    },
    {
      tokenHash: hashSecret(refreshToken),
      grantId,
      kind: 'refresh',
      expiresAt: sql`now() + make_interval(secs => ${OAUTH_REFRESH_TOKEN_SECONDS})`,
    },
  ]);
  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: OAUTH_ACCESS_TOKEN_SECONDS,
    refresh_token: refreshToken,
    scope,
  };
}

const grantColumns = {
  grantId: oauthGrants.id,
  clientId: oauthGrants.clientId,
  scope: oauthGrants.scope,
  resource: oauthGrants.resource,
  grantRevokedAt: oauthGrants.revokedAt,
};

async function exchangeCode(params: URLSearchParams, clientId: string): Promise<TokenResult> {
  const code = params.get('code');
  const redirectUri = params.get('redirect_uri');
  const verifier = params.get('code_verifier');
  if (!code || !redirectUri || !verifier)
    return failure('invalid_request', 'code, redirect_uri and code_verifier are required.');
  return db().transaction(async (tx): Promise<TokenResult> => {
    const [row] = await tx
      .select({
        id: oauthCodes.id,
        redirectUri: oauthCodes.redirectUri,
        codeChallenge: oauthCodes.codeChallenge,
        usedAt: oauthCodes.usedAt,
        expired: sql<boolean>`${oauthCodes.expiresAt} <= now()`,
        ...grantColumns,
      })
      .from(oauthCodes)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthCodes.grantId))
      .where(eq(oauthCodes.codeHash, hashSecret(code)))
      .for('update', { of: oauthCodes });
    const invalid = failure('invalid_grant', 'The authorization code is invalid or expired.');
    if (!row || row.clientId !== clientId) return invalid;
    if (row.usedAt) {
      // A replayed code may have been stolen: end everything it produced.
      await revokeGrantWith(tx, row.grantId, 'its authorization code was reused');
      return invalid;
    }
    const limited = await admitGrant(tx, row.grantId);
    if (limited) return limited;
    if (row.expired || row.grantRevokedAt) return invalid;
    if (row.redirectUri !== redirectUri)
      return failure('invalid_grant', 'redirect_uri does not match the authorization request.');
    if (!verifyPkceS256(verifier, row.codeChallenge))
      return failure('invalid_grant', 'The PKCE code_verifier does not match.');
    const resource = params.get('resource');
    if (resource !== null && resource !== row.resource)
      return failure('invalid_target', `The only resource is ${row.resource}.`);
    await tx
      .update(oauthCodes)
      .set({ usedAt: sql`now()` })
      .where(eq(oauthCodes.id, row.id));
    return { ok: true, body: await issueTokens(tx, row.grantId, row.scope) };
  });
}

async function refresh(params: URLSearchParams, clientId: string): Promise<TokenResult> {
  const token = params.get('refresh_token');
  if (!token) return failure('invalid_request', 'refresh_token is required.');
  const invalid = failure('invalid_grant', 'The refresh token is invalid, expired or revoked.');
  if (!isOAuthRefreshToken(token)) return invalid;
  return db().transaction(async (tx): Promise<TokenResult> => {
    const [row] = await tx
      .select({
        id: oauthTokens.id,
        usedAt: oauthTokens.usedAt,
        revokedAt: oauthTokens.revokedAt,
        expired: sql<boolean>`${oauthTokens.expiresAt} <= now()`,
        ...grantColumns,
      })
      .from(oauthTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
      .where(and(eq(oauthTokens.tokenHash, hashSecret(token)), eq(oauthTokens.kind, 'refresh')))
      .for('update', { of: oauthTokens });
    if (!row || row.clientId !== clientId) return invalid;
    if (row.usedAt) {
      // Refresh tokens rotate; a second use means one copy leaked.
      await revokeGrantWith(tx, row.grantId, 'a rotated refresh token was reused');
      return invalid;
    }
    const limited = await admitGrant(tx, row.grantId);
    if (limited) return limited;
    if (row.revokedAt || row.expired || row.grantRevokedAt) return invalid;
    const scope = refreshScope(params.get('scope'), row.scope);
    if (!scope)
      return failure('invalid_scope', `This grant allows at most the ${row.scope} scope.`);
    const resource = params.get('resource');
    if (resource !== null && resource !== row.resource)
      return failure('invalid_target', `The only resource is ${row.resource}.`);
    await tx
      .update(oauthTokens)
      .set({ usedAt: sql`now()` })
      .where(eq(oauthTokens.id, row.id));
    return { ok: true, body: await issueTokens(tx, row.grantId, scope) };
  });
}

/** Expired codes and tokens are no longer useful; keep the tables small. */
async function pruneExpired() {
  await db()
    .delete(oauthCodes)
    .where(lt(oauthCodes.expiresAt, sql`now() - interval '1 hour'`));
  await db()
    .delete(oauthTokens)
    .where(lt(oauthTokens.expiresAt, sql`now() - interval '1 day'`));
}

/** Token endpoint (RFC 6749 §3.2) for public clients: authorization_code and refresh_token. */
export async function handleTokenRequest(
  params: URLSearchParams,
  basicClientId: string | null,
): Promise<TokenResult> {
  const clientId = params.get('client_id') ?? basicClientId;
  if (!clientId) return failure('invalid_client', 'client_id is required.', 401);
  if (!(await clientExists(clientId))) return failure('invalid_client', 'Unknown client.', 401);
  const grantType = params.get('grant_type');
  if (grantType === 'authorization_code') {
    const result = await exchangeCode(params, clientId);
    if (result.ok) await pruneExpired();
    return result;
  }
  if (grantType === 'refresh_token') return refresh(params, clientId);
  return grantType
    ? failure('unsupported_grant_type', 'Use authorization_code or refresh_token.')
    : failure('invalid_request', 'grant_type is required.');
}

/**
 * Token revocation (RFC 7009). Either token ends the whole grant. Unknown
 * tokens, and tokens of another client, are ignored; the caller always gets 200.
 */
export async function revokeOAuthToken(token: string, clientId: string | null) {
  await db().transaction(async (tx) => {
    const [row] = await tx
      .select({ grantId: oauthTokens.grantId, clientId: oauthGrants.clientId })
      .from(oauthTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
      .where(and(eq(oauthTokens.tokenHash, hashSecret(token)), isNull(oauthGrants.revokedAt)));
    if (!row || (clientId !== null && clientId !== row.clientId)) return;
    await revokeGrantWith(tx, row.grantId, 'the client revoked its token');
  });
}
