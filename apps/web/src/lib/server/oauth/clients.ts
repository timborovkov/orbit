import 'server-only';

import { randomBytes } from 'node:crypto';

import { and, eq, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import {
  cleanDisplayName,
  OAUTH_CLIENT_NAME_MAX,
  redirectDisplayHost,
  redirectUriProblem,
} from '@/lib/oauth';
import { oauthClients } from '@/lib/schema';

/** Registrations kept while nobody has consented to them; the endpoint is unauthenticated. */
export const OAUTH_PENDING_CLIENT_LIMIT = 50;
const PENDING_CLIENT_HOURS = 24;
/** A new registration cannot be pushed out before it has had this long to reach consent. */
const PROTECTED_MINUTES = 10;
// Serialises the pending-client cap across concurrent registrations.
const REGISTRATION_LOCK_KEY = 712_663;
// Metadata document clients are cached only after a signed-in administrator's
// request fetched them, so they neither count toward the cap nor expire here.
const pendingRegistration = and(
  isNull(oauthClients.authorizedAt),
  eq(oauthClients.kind, 'registered'),
);

const registrationInput = z.object({
  redirect_uris: z.array(z.string()).min(1).max(10),
  client_name: z.string().max(1000).optional(),
  token_endpoint_auth_method: z.string().optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
});

type RegistrationError = {
  ok: false;
  status: 400 | 429;
  error: 'invalid_redirect_uri' | 'invalid_client_metadata' | 'temporarily_unavailable';
  description: string;
};

/** Dynamic Client Registration (RFC 7591) for public clients only. */
export async function registerOAuthClient(
  body: unknown,
): Promise<{ ok: true; client: Record<string, unknown> } | RegistrationError> {
  const parsed = registrationInput.safeParse(body);
  if (!parsed.success)
    return {
      ok: false,
      status: 400,
      error: 'invalid_client_metadata',
      description: 'Send redirect_uris as an array of one to ten URIs.',
    };
  const input = parsed.data;
  for (const uri of input.redirect_uris) {
    const problem = redirectUriProblem(uri);
    if (problem)
      return { ok: false, status: 400, error: 'invalid_redirect_uri', description: problem };
  }
  if ((input.token_endpoint_auth_method ?? 'none') !== 'none')
    return {
      ok: false,
      status: 400,
      error: 'invalid_client_metadata',
      description: 'Orbit registers public clients only: token_endpoint_auth_method must be none.',
    };
  const grantTypes = input.grant_types ?? ['authorization_code'];
  if (grantTypes.some((type) => type !== 'authorization_code' && type !== 'refresh_token'))
    return {
      ok: false,
      status: 400,
      error: 'invalid_client_metadata',
      description: 'Supported grant types are authorization_code and refresh_token.',
    };
  if ((input.response_types ?? ['code']).some((type) => type !== 'code'))
    return {
      ok: false,
      status: 400,
      error: 'invalid_client_metadata',
      description: 'The only supported response type is code.',
    };
  const redirectUris = [...new Set(input.redirect_uris)];
  const clientName =
    cleanDisplayName(input.client_name ?? '', OAUTH_CLIENT_NAME_MAX) ||
    redirectDisplayHost(redirectUris[0] ?? '');

  return db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${REGISTRATION_LOCK_KEY})`);
    await tx
      .delete(oauthClients)
      .where(
        and(
          pendingRegistration,
          lt(oauthClients.createdAt, sql`now() - make_interval(hours => ${PENDING_CLIENT_HOURS})`),
        ),
      );
    // At the cap the oldest waiting registration makes room, but only once it
    // has had PROTECTED_MINUTES to reach consent. A flood can then delay new
    // registrations, never lock them out for long or push out one in progress.
    await tx.execute(sql`
      DELETE FROM oauth_clients WHERE client_id IN (
        SELECT client_id FROM oauth_clients
        WHERE authorized_at IS NULL AND kind = 'registered'
        ORDER BY created_at DESC
        OFFSET ${OAUTH_PENDING_CLIENT_LIMIT - 1}
      ) AND created_at < now() - make_interval(mins => ${PROTECTED_MINUTES})
    `);
    const [pending] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(oauthClients)
      .where(pendingRegistration);
    if ((pending?.count ?? 0) >= OAUTH_PENDING_CLIENT_LIMIT)
      return {
        ok: false as const,
        status: 429 as const,
        error: 'temporarily_unavailable' as const,
        description: 'Too many clients registered in the last few minutes. Try again shortly.',
      };
    const [row] = await tx
      .insert(oauthClients)
      .values({
        clientId: randomBytes(16).toString('base64url'),
        clientName,
        redirectUris,
      })
      .returning();
    if (!row) throw new Error('OAuth client registration returned no row');
    return {
      ok: true as const,
      client: {
        client_id: row.clientId,
        client_id_issued_at: Math.floor(row.createdAt.getTime() / 1000),
        client_name: row.clientName,
        redirect_uris: row.redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
    };
  });
}
