/**
 * OAuth 2.1 authorization server rules that need no database or request state:
 * metadata documents, redirect-URI policy, PKCE and scope parsing. The server
 * modules in `lib/server/oauth` apply them. Never import this from a Client
 * Component: it uses `node:crypto`.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

import { type Scope, scopeIncludes, SCOPES } from '@/lib/principal';

export const OAUTH_ACCESS_TOKEN_PREFIX = 'orbit_oat_';
export const OAUTH_REFRESH_TOKEN_PREFIX = 'orbit_ort_';
export const OAUTH_ACCESS_TOKEN_SECONDS = 3600;
export const OAUTH_REFRESH_TOKEN_SECONDS = 30 * 86_400;
export const OAUTH_CODE_SECONDS = 60;
export const OAUTH_CLIENT_NAME_MAX = 100;
export const OAUTH_GRANT_NAME_MAX = 80;
const TOKEN_BODY = /^[A-Za-z0-9_-]{43}$/;

const MCP_PATH = '/api/mcp';
const PROTECTED_RESOURCE_PATH = '/.well-known/oauth-protected-resource';

export function oauthIssuer(appUrl: string) {
  return new URL(appUrl).origin;
}

/** The RFC 8707 resource indicator for Orbit's MCP endpoint. */
export function mcpResourceUrl(appUrl: string) {
  return `${oauthIssuer(appUrl)}${MCP_PATH}`;
}

/** RFC 9728 path-suffixed metadata URL for the MCP endpoint. */
export function mcpResourceMetadataUrl(appUrl: string) {
  return `${oauthIssuer(appUrl)}${PROTECTED_RESOURCE_PATH}${MCP_PATH}`;
}

/** RFC 9728 protected resource metadata. */
export function protectedResourceMetadata(appUrl: string) {
  return {
    resource: mcpResourceUrl(appUrl),
    authorization_servers: [oauthIssuer(appUrl)],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'Orbit',
  };
}

/** RFC 8414 authorization server metadata. */
export function authorizationServerMetadata(appUrl: string) {
  const issuer = oauthIssuer(appUrl);
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [...SCOPES],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
  };
}

/**
 * `WWW-Authenticate` for a refused MCP request (RFC 6750 and RFC 9728). MCP
 * clients request the challenge's `scope` before `scopes_supported` (SEP-835),
 * so naming read keeps consent from defaulting to admin; the administrator
 * still chooses the scope on the consent screen.
 */
export function bearerChallenge(options: { resourceMetadataUrl?: string; invalidToken: boolean }) {
  const parts = ['realm="Orbit"'];
  if (options.resourceMetadataUrl)
    parts.push(`resource_metadata="${options.resourceMetadataUrl}"`, 'scope="read"');
  if (options.invalidToken) parts.push('error="invalid_token"');
  return `Bearer ${parts.join(', ')}`;
}

const blockedSchemes = new Set([
  'javascript:',
  'data:',
  'file:',
  'vbscript:',
  'about:',
  'blob:',
  'filesystem:',
  'ws:',
  'wss:',
  'ftp:',
  'mailto:',
]);
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Redirect URI policy for registration: HTTPS, HTTP only on loopback (any port,
 * RFC 8252), or a private-use scheme for native apps. Returns a reason when
 * the URI is refused, otherwise null.
 */
export function redirectUriProblem(value: string): string | null {
  if (value.length > 2000) return 'Redirect URIs must be at most 2000 characters.';
  if (value.includes('#')) return 'Redirect URIs must not contain a fragment.';
  if (!URL.canParse(value)) return 'Redirect URIs must be absolute URIs.';
  const url = new URL(value);
  const scheme = url.protocol.toLowerCase();
  if (url.username || url.password) return 'Redirect URIs must not contain credentials.';
  if (scheme === 'https:') return url.hostname ? null : 'HTTPS redirect URIs need a host.';
  if (scheme === 'http:')
    return loopbackHosts.has(url.hostname)
      ? null
      : 'HTTP redirect URIs are allowed only for loopback hosts.';
  if (blockedSchemes.has(scheme)) return `The ${scheme} scheme is not allowed.`;
  return /^[a-z][a-z0-9+.-]*:$/.test(scheme) ? null : 'Redirect URIs need a valid scheme.';
}

const LOOPBACK_AUTHORITY = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?=[/?]|$)/;

/**
 * Whether a requested redirect URI is one the client registered or published.
 * The match is exact, except that a loopback HTTP URI may use any port: native
 * apps such as Claude Code listen on a free port chosen at sign-in (RFC 8252
 * §7.3).
 */
export function redirectUriAllowed(requested: string, allowed: readonly string[]) {
  if (allowed.includes(requested)) return true;
  if (redirectUriProblem(requested) || !LOOPBACK_AUTHORITY.test(requested)) return false;
  const withoutPort = (uri: string) => uri.replace(LOOPBACK_AUTHORITY, 'http://$1');
  return allowed.some((uri) => withoutPort(uri) === withoutPort(requested));
}

/** Largest Client ID Metadata Document Orbit reads, in bytes. */
export const CLIENT_METADATA_MAX_BYTES = 5 * 1024;
const CLIENT_METADATA_MIN_SECONDS = 5 * 60;
const CLIENT_METADATA_MAX_SECONDS = 24 * 3600;
const CLIENT_METADATA_DEFAULT_SECONDS = 3600;
const GRANT_TYPES = ['authorization_code', 'refresh_token'];

/**
 * Whether a client_id names a Client ID Metadata Document rather than a
 * registration. Registered IDs are base64url and never contain a scheme.
 */
export function isMetadataDocumentClientId(value: string) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
}

/**
 * Client ID Metadata Document URL policy: an https URL with a path, no
 * credentials, query, fragment or dot segments, in the canonical form so the
 * exact-string comparison with the document's client_id is unambiguous, and
 * not on Orbit's own host. Returns a reason when refused, otherwise null.
 */
export function clientIdUrlProblem(value: string, appUrl: string): string | null {
  if (value.length > 2000) return 'The client ID URL must be at most 2000 characters.';
  if (/[\p{Cc}\s\\]/u.test(value) || !URL.canParse(value))
    return 'The client ID is not a valid URL.';
  const url = new URL(value);
  if (url.protocol !== 'https:') return 'A client ID URL must use https.';
  if (url.username || url.password) return 'A client ID URL must not contain credentials.';
  if (value.includes('#')) return 'A client ID URL must not contain a fragment.';
  if (value.includes('?')) return 'A client ID URL must not contain a query.';
  const rawPath = value.slice(url.origin.length);
  if (rawPath.split('/').some((segment) => /^(?:\.|%2e){1,2}$/i.test(segment)))
    return 'A client ID URL must not contain dot segments.';
  if (url.pathname === '/') return 'A client ID URL must have a path.';
  if (url.href !== value) return 'A client ID URL must be written in its canonical form.';
  if (url.hostname === new URL(appUrl).hostname)
    return 'A client ID URL must not be on Orbit’s own host.';
  return null;
}

export type ClientMetadata = { clientName: string; redirectUris: string[] };

const stringList = (value: unknown): string[] | null =>
  Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : null;

/**
 * Validates a fetched Client ID Metadata Document for a public client. The
 * logo is ignored: Orbit never shows client-supplied images.
 */
export function parseClientMetadataDocument(
  document: unknown,
  clientId: string,
): { ok: true; metadata: ClientMetadata } | { ok: false; message: string } {
  const fail = (message: string) => ({ ok: false as const, message });
  if (typeof document !== 'object' || document === null || Array.isArray(document))
    return fail('The client metadata document is not a JSON object.');
  const doc = document as Record<string, unknown>;
  if (doc.client_id !== clientId)
    return fail('The client metadata document names a different client_id.');
  if ('client_secret' in doc || 'client_secret_expires_at' in doc)
    return fail('A client metadata document must not contain a client secret.');
  const clientName =
    typeof doc.client_name === 'string'
      ? cleanDisplayName(doc.client_name, OAUTH_CLIENT_NAME_MAX)
      : '';
  if (!clientName) return fail('The client metadata document needs a client_name.');
  const redirectUris = stringList(doc.redirect_uris);
  if (!redirectUris?.length || redirectUris.length > 10)
    return fail('The client metadata document needs one to ten redirect_uris.');
  for (const uri of redirectUris) {
    const problem = redirectUriProblem(uri);
    if (problem) return fail(problem);
  }
  const methods =
    doc.token_endpoint_auth_methods_supported !== undefined
      ? stringList(doc.token_endpoint_auth_methods_supported)
      : doc.token_endpoint_auth_method !== undefined
        ? stringList([doc.token_endpoint_auth_method])
        : ['none'];
  if (!methods?.includes('none'))
    return fail('Orbit accepts public clients only: the token endpoint auth method must be none.');
  const grantTypes = doc.grant_types === undefined ? GRANT_TYPES : stringList(doc.grant_types);
  if (!grantTypes?.includes('authorization_code'))
    return fail('The client must support the authorization_code grant type.');
  const responseTypes =
    doc.response_types === undefined ? ['code'] : stringList(doc.response_types);
  if (!responseTypes?.includes('code'))
    return fail('The client must support the code response type.');
  return { ok: true, metadata: { clientName, redirectUris: [...new Set(redirectUris)] } };
}

/**
 * Seconds to cache a valid metadata document: Cache-Control max-age clamped
 * to five minutes through a day, or an hour without one. `no-store` and
 * `no-cache` get the minimum, so a busy consent screen still fetches rarely.
 */
export function clientMetadataCacheSeconds(cacheControl: string | null) {
  const directives = (cacheControl ?? '')
    .toLowerCase()
    .split(',')
    .map((part) => part.trim());
  if (directives.some((part) => part === 'no-store' || part === 'no-cache'))
    return CLIENT_METADATA_MIN_SECONDS;
  const maxAge = directives
    .map((part) => /^max-age\s*=\s*"?(\d+)"?$/.exec(part)?.[1])
    .find((value) => value !== undefined);
  if (maxAge === undefined) return CLIENT_METADATA_DEFAULT_SECONDS;
  return Math.min(
    Math.max(Number(maxAge), CLIENT_METADATA_MIN_SECONDS),
    CLIENT_METADATA_MAX_SECONDS,
  );
}

/** Host shown on the consent screen, or the scheme for a native app's URI. */
export function redirectDisplayHost(redirectUri: string) {
  const url = new URL(redirectUri);
  return url.host || url.protocol.replace(/:$/, '');
}

/** Whether the redirect goes to an app on the administrator's own computer. */
export function isLoopbackRedirect(redirectUri: string) {
  return loopbackHosts.has(new URL(redirectUri).hostname);
}

const CODE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const CODE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

export function isCodeChallenge(value: string) {
  return CODE_CHALLENGE.test(value);
}

/** PKCE S256 (RFC 7636): BASE64URL(SHA256(verifier)) must equal the challenge. */
export function verifyPkceS256(verifier: string, challenge: string) {
  if (!CODE_VERIFIER.test(verifier) || !CODE_CHALLENGE.test(challenge)) return false;
  const expected = createHash('sha256').update(verifier).digest('base64url');
  return timingSafeEqual(Buffer.from(expected), Buffer.from(challenge));
}

/**
 * The scope a space-separated `scope` parameter asks for. Scopes are ordered,
 * so the highest named one wins; an absent scope means read. Unknown values
 * return null.
 */
export function parseRequestedScope(value: string | null | undefined): Scope | null {
  const names = (value ?? '').split(' ').filter(Boolean);
  if (!names.length) return 'read';
  let highest: Scope = 'read';
  for (const name of names) {
    if (!(SCOPES as readonly string[]).includes(name)) return null;
    if (scopeIncludes(name as Scope, highest)) highest = name as Scope;
  }
  return highest;
}

/** The scope a refresh request gets: the granted one or a narrower one, never a wider one. */
export function refreshScope(requested: string | null, granted: Scope): Scope | null {
  if (requested === null) return granted;
  const scope = parseRequestedScope(requested);
  return scope !== null && scopeIncludes(granted, scope) ? scope : null;
}

/**
 * A same-origin path to return to after sign-in, or null. Only relative paths
 * with a single leading slash; never `//host`, backslashes or a scheme.
 */
export function safeNextPath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 4000) return null;
  if (!value.startsWith('/') || value.startsWith('//')) return null;
  if (/[\\\p{Cc}]/u.test(value)) return null;
  const base = 'http://orbit.invalid';
  const url = new URL(value, base);
  if (url.origin !== base) return null;
  return `${url.pathname}${url.search}`;
}

/** Appends OAuth response parameters to a registered redirect URI. */
export function oauthRedirectUrl(redirectUri: string, params: Record<string, string | undefined>) {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params))
    if (value !== undefined) url.searchParams.set(key, value);
  return url.toString();
}

/** The `orbit_oat_…` token from an `Authorization: Bearer` header, or null. */
export function parseOAuthAccessToken(header: string | null) {
  const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header ?? '');
  const token = match?.[1];
  if (!token?.startsWith(OAUTH_ACCESS_TOKEN_PREFIX)) return null;
  return TOKEN_BODY.test(token.slice(OAUTH_ACCESS_TOKEN_PREFIX.length)) ? token : null;
}

export function isOAuthRefreshToken(token: string) {
  return (
    token.startsWith(OAUTH_REFRESH_TOKEN_PREFIX) &&
    TOKEN_BODY.test(token.slice(OAUTH_REFRESH_TOKEN_PREFIX.length))
  );
}

/** Audit name for an OAuth grant. */
export function oauthGrantActor(name: string, scope: Scope) {
  return `${name} (${scope} grant)`;
}

/** Trims a client-supplied name and strips control characters. */
export function cleanDisplayName(value: string, max: number) {
  return value
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}
