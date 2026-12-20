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

/** Host shown on the consent screen, or the scheme for a native app's URI. */
export function redirectDisplayHost(redirectUri: string) {
  const url = new URL(redirectUri);
  return url.host || url.protocol.replace(/:$/, '');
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

/** A refresh request may keep or narrow the granted scope, never widen it. */
export function refreshScopeAllowed(requested: string | null, granted: Scope) {
  if (requested === null) return true;
  const scope = parseRequestedScope(requested);
  return scope !== null && scopeIncludes(granted, scope);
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
