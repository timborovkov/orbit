import 'server-only';

import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { oauthGrantActor, parseOAuthAccessToken, redirectDisplayHost } from '@/lib/oauth';
import type { Principal, Scope } from '@/lib/principal';
import { audit, oauthClients, oauthGrants, oauthTokens } from '@/lib/schema';
import { authenticateBearer } from '@/lib/server/api-tokens';
import { hashSecret } from '@/lib/server/oauth/secrets';

/** Requests per grant per fixed one-minute window, the same as an API token. */
export const OAUTH_GRANT_REQUESTS_PER_MINUTE = 120;

type Tx = Parameters<Parameters<ReturnType<typeof db>['transaction']>[0]>[0];

/**
 * Revokes a grant and every token it issued. Without an administrator actor
 * the audit row is attributed to the grant itself, with the reason.
 */
export async function revokeGrantWith(
  tx: Tx,
  grantId: string,
  reason: string | null,
  actor?: string,
) {
  const [grant] = await tx
    .update(oauthGrants)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(oauthGrants.id, grantId), isNull(oauthGrants.revokedAt)))
    .returning({ name: oauthGrants.name, scope: oauthGrants.scope });
  if (!grant) return false;
  await tx
    .update(oauthTokens)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(oauthTokens.grantId, grantId), isNull(oauthTokens.revokedAt)));
  await tx.insert(audit).values({
    actor: actor ?? oauthGrantActor(grant.name, grant.scope),
    action: revocationAction(grant.name, reason),
  });
  return true;
}

const revocationAction = (name: string, reason: string | null) =>
  `Revoked OAuth grant ${name}${reason ? ` because ${reason}` : ''}`;

/** Revokes every live grant of a client and their tokens, audited per grant. */
export async function revokeClientGrants(clientId: string, reason: string) {
  await db().transaction(async (tx) => {
    const grants = await tx
      .update(oauthGrants)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(oauthGrants.clientId, clientId), isNull(oauthGrants.revokedAt)))
      .returning({ id: oauthGrants.id, name: oauthGrants.name, scope: oauthGrants.scope });
    if (!grants.length) return;
    await tx
      .update(oauthTokens)
      .set({ revokedAt: sql`now()` })
      .where(
        and(
          inArray(
            oauthTokens.grantId,
            grants.map((grant) => grant.id),
          ),
          isNull(oauthTokens.revokedAt),
        ),
      );
    await tx.insert(audit).values(
      grants.map((grant) => ({
        actor: oauthGrantActor(grant.name, grant.scope),
        action: revocationAction(grant.name, reason),
      })),
    );
  });
}

export async function revokeOAuthGrant(actor: string, grantId: string) {
  return db().transaction((tx) => revokeGrantWith(tx, grantId, null, actor));
}

/** Settings rows, newest first. Never returns codes or token hashes. */
export async function listOAuthGrants() {
  await requireAdmin();
  const live = sql<boolean>`(
    EXISTS (
      SELECT 1 FROM oauth_tokens t
      WHERE t.grant_id = ${oauthGrants.id} AND t.kind = 'refresh' AND t.used_at IS NULL
        AND t.revoked_at IS NULL AND t.expires_at > now()
    ) OR EXISTS (
      SELECT 1 FROM oauth_codes c
      WHERE c.grant_id = ${oauthGrants.id} AND c.used_at IS NULL AND c.expires_at > now()
    )
  )`;
  const rows = await db()
    .select({
      id: oauthGrants.id,
      name: oauthGrants.name,
      scope: oauthGrants.scope,
      redirectUri: oauthGrants.redirectUri,
      clientName: oauthClients.clientName,
      createdAt: oauthGrants.createdAt,
      lastUsedAt: oauthGrants.lastUsedAt,
      revokedAt: oauthGrants.revokedAt,
      live,
    })
    .from(oauthGrants)
    .innerJoin(oauthClients, eq(oauthClients.clientId, oauthGrants.clientId))
    .orderBy(desc(oauthGrants.createdAt));
  return rows.map(({ live: isLive, redirectUri, ...row }) => ({
    ...row,
    redirectHost: redirectDisplayHost(redirectUri),
    status: row.revokedAt
      ? ('revoked' as const)
      : isLive
        ? ('active' as const)
        : ('expired' as const),
  }));
}

type BearerResult =
  { ok: true; principal: Principal } | { ok: false; status: 401 | 429; reason: string };

/**
 * Authenticates an `orbit_oat_` access token: one update matches an unexpired,
 * unrevoked token of a live grant, counts the request in the grant's window
 * and records the use.
 */
async function authenticateOAuthAccessToken(token: string): Promise<BearerResult> {
  const restart = sql`${oauthGrants.windowStart} < now() - interval '1 minute'`;
  const [row] = await db()
    .update(oauthGrants)
    .set({
      windowRequests: sql`CASE WHEN ${restart} THEN 1 ELSE ${oauthGrants.windowRequests} + 1 END`,
      windowStart: sql`CASE WHEN ${restart} THEN now() ELSE ${oauthGrants.windowStart} END`,
      lastUsedAt: sql`now()`,
    })
    .from(oauthTokens)
    .where(
      and(
        eq(oauthTokens.grantId, oauthGrants.id),
        eq(oauthTokens.tokenHash, hashSecret(token)),
        eq(oauthTokens.kind, 'access'),
        isNull(oauthTokens.revokedAt),
        sql`${oauthTokens.expiresAt} > now()`,
        isNull(oauthGrants.revokedAt),
      ),
    )
    .returning({
      id: oauthGrants.id,
      name: oauthGrants.name,
      scope: sql<Scope>`coalesce(${oauthTokens.scope}, ${oauthGrants.scope})`,
      grantScope: oauthGrants.scope,
      windowRequests: oauthGrants.windowRequests,
    });
  if (!row) return { ok: false, status: 401, reason: 'Invalid, expired or revoked token' };
  if (row.windowRequests > OAUTH_GRANT_REQUESTS_PER_MINUTE)
    return { ok: false, status: 429, reason: 'Rate limit exceeded; retry in a minute' };
  return {
    ok: true,
    principal: {
      actor: oauthGrantActor(row.name, row.grantScope),
      scope: row.scope,
      credentialId: row.id,
    },
  };
}

/**
 * Authenticates a management request with either an OAuth access token or a
 * personal API token. Reads no cookies; independent of `AUTH_DISABLED`.
 */
export function authenticateManagementBearer(header: string | null): Promise<BearerResult> {
  const oauthToken = parseOAuthAccessToken(header);
  return oauthToken ? authenticateOAuthAccessToken(oauthToken) : authenticateBearer(header);
}
