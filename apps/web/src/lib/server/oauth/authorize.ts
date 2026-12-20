import 'server-only';

import { randomBytes } from 'node:crypto';

import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import {
  cleanDisplayName,
  isCodeChallenge,
  mcpResourceUrl,
  OAUTH_CODE_SECONDS,
  OAUTH_GRANT_NAME_MAX,
  oauthIssuer,
  oauthRedirectUrl,
  parseRequestedScope,
  redirectDisplayHost,
} from '@/lib/oauth';
import { type Scope, SCOPES } from '@/lib/principal';
import { audit, oauthClients, oauthCodes, oauthGrants } from '@/lib/schema';
import { hashSecret } from '@/lib/server/oauth/secrets';

export type AuthorizationRequest = {
  clientId: string;
  clientName: string;
  redirectUri: string;
  redirectHost: string;
  codeChallenge: string;
  state: string | undefined;
  scope: Scope;
  resource: string;
};

type Validation =
  | { kind: 'ok'; request: AuthorizationRequest }
  /** Shown on the page, never redirected: the redirect target is not trusted. */
  | { kind: 'invalid'; message: string }
  /** An RFC 6749 error sent back to the client's registered redirect URI. */
  | { kind: 'redirect'; url: string };

const singleValued = [
  'response_type',
  'client_id',
  'redirect_uri',
  'code_challenge',
  'code_challenge_method',
  'state',
  'scope',
  'resource',
] as const;

/** Validates an authorization request (RFC 6749 §4.1.1 with PKCE and RFC 8707). */
export async function validateAuthorizationRequest(
  params: URLSearchParams,
  appUrl: string,
): Promise<Validation> {
  const one = (key: string) => params.get(key) ?? undefined;
  const clientId = one('client_id');
  const redirectUri = one('redirect_uri');
  if (!clientId || params.getAll('client_id').length > 1)
    return { kind: 'invalid', message: 'The request does not name a registered client.' };
  const [client] = await db()
    .select({ name: oauthClients.clientName, redirectUris: oauthClients.redirectUris })
    .from(oauthClients)
    .where(eq(oauthClients.clientId, clientId));
  if (!client)
    return {
      kind: 'invalid',
      message: 'This client is not registered with Orbit, or its registration expired.',
    };
  if (!redirectUri || params.getAll('redirect_uri').length > 1)
    return { kind: 'invalid', message: 'The request does not include a redirect URI.' };
  if (!client.redirectUris.includes(redirectUri))
    return { kind: 'invalid', message: 'The redirect URI does not match the client registration.' };

  const state = one('state');
  const fail = (error: string, description: string): Validation => ({
    kind: 'redirect',
    url: oauthRedirectUrl(redirectUri, {
      error,
      error_description: description,
      state,
      iss: oauthIssuer(appUrl),
    }),
  });
  if (singleValued.some((key) => params.getAll(key).length > 1))
    return fail('invalid_request', 'Each parameter may appear only once.');
  if (one('response_type') !== 'code')
    return fail('unsupported_response_type', 'Orbit supports only response_type=code.');
  const codeChallenge = one('code_challenge');
  if (!codeChallenge || !isCodeChallenge(codeChallenge))
    return fail('invalid_request', 'A PKCE code_challenge is required.');
  if (one('code_challenge_method') !== 'S256')
    return fail('invalid_request', 'Orbit requires code_challenge_method=S256.');
  const scope = parseRequestedScope(one('scope'));
  if (!scope) return fail('invalid_scope', 'Supported scopes are read, operate and admin.');
  const resource = mcpResourceUrl(appUrl);
  const requestedResource = one('resource');
  if (requestedResource !== undefined && requestedResource !== resource)
    return fail('invalid_target', `The only resource is ${resource}.`);

  return {
    kind: 'ok',
    request: {
      clientId,
      clientName: client.name,
      redirectUri,
      redirectHost: redirectDisplayHost(redirectUri),
      codeChallenge,
      state,
      scope,
      resource,
    },
  };
}

export const consentInput = z.object({
  name: z
    .string()
    .transform((value) => cleanDisplayName(value, OAUTH_GRANT_NAME_MAX + 1))
    .pipe(
      z
        .string()
        .min(1, 'Name the connection.')
        .max(OAUTH_GRANT_NAME_MAX, `Use at most ${OAUTH_GRANT_NAME_MAX} characters.`),
    ),
  scope: z.enum(SCOPES),
});

/**
 * Records the administrator's consent: a grant and a one-time authorization
 * code bound to the client, redirect URI, PKCE challenge, scope and resource.
 * Returns the redirect URL carrying the code.
 */
export async function approveAuthorization(
  actor: string,
  request: AuthorizationRequest,
  consent: z.infer<typeof consentInput>,
  appUrl: string,
) {
  const code = randomBytes(32).toString('base64url');
  await db().transaction(async (tx) => {
    const [grant] = await tx
      .insert(oauthGrants)
      .values({
        clientId: request.clientId,
        name: consent.name,
        scope: consent.scope,
        resource: request.resource,
        redirectUri: request.redirectUri,
        createdBy: actor,
      })
      .returning({ id: oauthGrants.id });
    if (!grant) throw new Error('OAuth grant insert returned no row');
    await tx
      .update(oauthClients)
      .set({ authorizedAt: sql`coalesce(${oauthClients.authorizedAt}, now())` })
      .where(eq(oauthClients.clientId, request.clientId));
    await tx.insert(oauthCodes).values({
      codeHash: hashSecret(code),
      grantId: grant.id,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
      expiresAt: sql`now() + make_interval(secs => ${OAUTH_CODE_SECONDS})`,
    });
    await tx.insert(audit).values({
      actor,
      action: `Connected ${request.clientName} (${request.redirectHost}) as ${consent.scope} grant ${consent.name}`,
    });
  });
  return oauthRedirectUrl(request.redirectUri, {
    code,
    state: request.state,
    iss: oauthIssuer(appUrl),
  });
}

/** The client's redirect when the administrator declines. */
export function denyAuthorization(request: AuthorizationRequest, appUrl: string) {
  return oauthRedirectUrl(request.redirectUri, {
    error: 'access_denied',
    error_description: 'The administrator declined the request.',
    state: request.state,
    iss: oauthIssuer(appUrl),
  });
}
