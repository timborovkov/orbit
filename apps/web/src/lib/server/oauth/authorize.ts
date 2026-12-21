import 'server-only';

import { randomBytes } from 'node:crypto';

import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import {
  cleanDisplayName,
  isCodeChallenge,
  isLoopbackRedirect,
  isMetadataDocumentClientId,
  mcpResourceUrl,
  OAUTH_CODE_SECONDS,
  OAUTH_GRANT_NAME_MAX,
  oauthIssuer,
  oauthRedirectUrl,
  parseRequestedScope,
  redirectDisplayHost,
  redirectUriAllowed,
} from '@/lib/oauth';
import { type Scope, SCOPES } from '@/lib/principal';
import { audit, oauthClients, oauthCodes, oauthGrants } from '@/lib/schema';
import {
  type ClientMetadataFetcher,
  resolveMetadataDocumentClient,
} from '@/lib/server/oauth/client-metadata';
import { hashSecret } from '@/lib/server/oauth/secrets';

export type AuthorizationRequest = {
  clientId: string;
  clientName: string;
  /** The client ID URL's host for a metadata document client; null for a registered one. */
  publisherHost: string | null;
  redirectUri: string;
  redirectHost: string;
  /** The code goes to an app on the administrator's computer, which no publisher can vouch for. */
  redirectIsLocal: boolean;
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
  | { kind: 'redirect'; url: string }
  /** The client's metadata document must be fetched, which needs an administrator session. */
  | { kind: 'sign_in' };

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

async function registeredClient(clientId: string) {
  const [client] = await db()
    .select({ clientName: oauthClients.clientName, redirectUris: oauthClients.redirectUris })
    .from(oauthClients)
    .where(and(eq(oauthClients.clientId, clientId), eq(oauthClients.kind, 'registered')));
  return client;
}

/** Whether an administrator has ever approved this client, so its redirect URIs are trusted. */
async function wasAuthorized(clientId: string) {
  const [client] = await db()
    .select({ authorizedAt: oauthClients.authorizedAt })
    .from(oauthClients)
    .where(eq(oauthClients.clientId, clientId));
  return Boolean(client?.authorizedAt);
}

/**
 * Validates an authorization request (RFC 6749 §4.1.1 with PKCE and RFC 8707).
 * A client_id URL is resolved through its metadata document, fetched only when
 * `allowFetch` says an administrator is signed in.
 */
export async function validateAuthorizationRequest(
  params: URLSearchParams,
  appUrl: string,
  options: { allowFetch: boolean; fetchDocument?: ClientMetadataFetcher } = { allowFetch: false },
): Promise<Validation> {
  const one = (key: string) => params.get(key) ?? undefined;
  const clientId = one('client_id');
  const redirectUri = one('redirect_uri');
  if (!clientId || params.getAll('client_id').length > 1)
    return { kind: 'invalid', message: 'The request does not name a registered client.' };
  const isDocument = isMetadataDocumentClientId(clientId);
  let client: { clientName: string; redirectUris: string[] } | undefined;
  if (isDocument) {
    const resolved = await resolveMetadataDocumentClient(clientId, appUrl, options);
    if (resolved.kind !== 'client') return resolved;
    client = resolved.client;
  } else client = await registeredClient(clientId);
  if (!client)
    return {
      kind: 'invalid',
      message: 'This client is not registered with Orbit, or its registration expired.',
    };
  if (!redirectUri || params.getAll('redirect_uri').length > 1)
    return { kind: 'invalid', message: 'The request does not include a redirect URI.' };
  if (!redirectUriAllowed(redirectUri, client.redirectUris))
    return {
      kind: 'invalid',
      message: 'The redirect URI is not one the client registered or published.',
    };

  const state = one('state');
  // Anyone can register a client, so an error sent to one nobody approved would make Orbit's
  // address an open redirect (RFC 9700 §4.11.2). Those errors stay on the page. So do errors for
  // a loopback port the client did not list: anyone could aim one at a port on a visitor's machine.
  const fail = async (error: string, description: string): Promise<Validation> =>
    client.redirectUris.includes(redirectUri) && (await wasAuthorized(clientId))
      ? {
          kind: 'redirect',
          url: oauthRedirectUrl(redirectUri, {
            error,
            error_description: description,
            state,
            iss: oauthIssuer(appUrl),
          }),
        }
      : { kind: 'invalid', message: description };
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
      clientName: client.clientName,
      publisherHost: isDocument ? new URL(clientId).host : null,
      redirectUri,
      redirectHost: redirectDisplayHost(redirectUri),
      redirectIsLocal: isLoopbackRedirect(redirectUri),
      codeChallenge,
      state,
      scope,
      resource,
    },
  };
}

const consentInput = z.object({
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

/** What the consent form sends: full control also needs its own checkbox. */
export const consentFormInput = consentInput
  .extend({ confirmAdmin: z.literal('yes').nullish() })
  .refine(({ scope, confirmAdmin }) => scope !== 'admin' || confirmAdmin === 'yes', {
    message: 'Confirm that this client should get full control, or choose less access.',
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
