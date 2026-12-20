import 'server-only';

import { createHash, randomBytes } from 'node:crypto';

import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import {
  API_TOKEN_DISPLAY_LENGTH,
  API_TOKEN_EXPIRY_DAYS,
  API_TOKEN_PREFIX,
  apiTokenActor,
  parseBearerToken,
} from '@/lib/api-tokens';
import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { type Principal, SCOPES } from '@/lib/principal';
import { apiTokens, audit } from '@/lib/schema';

/** Requests per token per fixed one-minute window. */
export const API_TOKEN_REQUESTS_PER_MINUTE = 120;

export const apiTokenInput = z.object({
  name: z.string().trim().min(1, 'Name the token.').max(80, 'Use at most 80 characters.'),
  scope: z.enum(SCOPES),
  expiresInDays: z.coerce
    .number()
    .int()
    .refine(
      (days) => (API_TOKEN_EXPIRY_DAYS as readonly number[]).includes(days),
      'Choose an expiry.',
    ),
});
type ApiTokenInput = z.infer<typeof apiTokenInput>;

export function generateApiToken() {
  const token = `${API_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  return {
    token,
    hash: hashApiToken(token),
    displayPrefix: token.slice(0, API_TOKEN_DISPLAY_LENGTH),
  };
}

export function hashApiToken(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

const tokenView = {
  id: apiTokens.id,
  name: apiTokens.name,
  displayPrefix: apiTokens.displayPrefix,
  scope: apiTokens.scope,
  createdBy: apiTokens.createdBy,
  createdAt: apiTokens.createdAt,
  expiresAt: apiTokens.expiresAt,
  lastUsedAt: apiTokens.lastUsedAt,
  revokedAt: apiTokens.revokedAt,
};

/** Creates a token. The plaintext is returned here once and never stored. */
export async function createApiToken(actor: string, input: ApiTokenInput) {
  const { token, hash, displayPrefix } = generateApiToken();
  const expiresAt = new Date(Date.now() + input.expiresInDays * 86_400_000);
  try {
    return await db().transaction(async (tx) => {
      const [row] = await tx
        .insert(apiTokens)
        .values({
          name: input.name,
          tokenHash: hash,
          displayPrefix,
          scope: input.scope,
          createdBy: actor,
          expiresAt,
        })
        .returning(tokenView);
      await tx.insert(audit).values({
        actor,
        action: `Created ${input.scope} API token ${input.name}`,
      });
      return { token, row };
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { error: 'An active token already has that name.' };
    throw error;
  }
}

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if ('code' in error && error.code === '23505') return true;
  return 'cause' in error && isUniqueViolation(error.cause);
}

/** Settings rows, newest first. Never returns token hashes. */
export async function listApiTokens() {
  await requireAdmin();
  const rows = await db()
    .select({ ...tokenView, expired: sql<boolean>`${apiTokens.expiresAt} <= now()` })
    .from(apiTokens)
    .orderBy(desc(apiTokens.createdAt));
  return rows.map(({ expired, ...row }) => ({
    ...row,
    status: row.revokedAt
      ? ('revoked' as const)
      : expired
        ? ('expired' as const)
        : ('active' as const),
  }));
}

export async function revokeApiToken(actor: string, id: string) {
  return db().transaction(async (tx) => {
    const [row] = await tx
      .update(apiTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiTokens.id, id), isNull(apiTokens.revokedAt)))
      .returning({ name: apiTokens.name });
    if (!row) return false;
    await tx.insert(audit).values({ actor, action: `Revoked API token ${row.name}` });
    return true;
  });
}

type BearerResult =
  { ok: true; principal: Principal } | { ok: false; status: 401 | 429; reason: string };

/**
 * Authenticates an `Authorization` header for an external management adapter.
 * Reads no cookies or request state; it is independent of `AUTH_DISABLED`.
 * One update matches the hash, counts the request in the token's fixed window
 * and records the use.
 */
export async function authenticateBearer(
  authorizationHeader: string | null,
): Promise<BearerResult> {
  const token = parseBearerToken(authorizationHeader);
  if (!token) return { ok: false, status: 401, reason: 'Missing or malformed bearer token' };
  const restart = sql`${apiTokens.windowStart} < now() - interval '1 minute'`;
  const [row] = await db()
    .update(apiTokens)
    .set({
      windowRequests: sql`CASE WHEN ${restart} THEN 1 ELSE ${apiTokens.windowRequests} + 1 END`,
      windowStart: sql`CASE WHEN ${restart} THEN now() ELSE ${apiTokens.windowStart} END`,
      lastUsedAt: sql`now()`,
    })
    .where(
      and(
        eq(apiTokens.tokenHash, hashApiToken(token)),
        isNull(apiTokens.revokedAt),
        sql`${apiTokens.expiresAt} > now()`,
      ),
    )
    .returning({
      id: apiTokens.id,
      name: apiTokens.name,
      displayPrefix: apiTokens.displayPrefix,
      scope: apiTokens.scope,
      windowRequests: apiTokens.windowRequests,
    });
  if (!row) return { ok: false, status: 401, reason: 'Invalid, expired or revoked token' };
  if (row.windowRequests > API_TOKEN_REQUESTS_PER_MINUTE)
    return { ok: false, status: 429, reason: 'Rate limit exceeded; retry in a minute' };
  return {
    ok: true,
    principal: {
      actor: apiTokenActor(row.name, row.displayPrefix),
      scope: row.scope,
      credentialId: row.id,
    },
  };
}
