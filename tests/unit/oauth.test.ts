import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';

import {
  authorizationServerMetadata,
  bearerChallenge,
  cleanDisplayName,
  mcpResourceMetadataUrl,
  oauthRedirectUrl,
  parseOAuthAccessToken,
  parseRequestedScope,
  protectedResourceMetadata,
  redirectDisplayHost,
  redirectUriProblem,
  refreshScopeAllowed,
  safeNextPath,
  verifyPkceS256,
} from '@/lib/oauth';

test('redirect URIs allow HTTPS, loopback HTTP and native app schemes', () => {
  for (const uri of [
    'https://chatgpt.com/connector_platform_oauth_redirect',
    'https://claude.ai/api/mcp/auth_callback?x=1',
    'http://localhost:6274/oauth/callback',
    'http://127.0.0.1:53682/callback',
    'http://[::1]:8080/cb',
    'cursor://anysphere.cursor-retrieval/oauth/callback',
    'com.example.app:/oauth2redirect',
  ])
    expect(redirectUriProblem(uri)).toBeNull();
});

test('redirect URIs refuse fragments, credentials, remote HTTP and dangerous schemes', () => {
  for (const uri of [
    'https://example.com/cb#fragment',
    'https://user:pass@example.com/cb',
    'http://example.com/cb',
    'http://localhost.evil.com/cb',
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,hi',
    'file:///etc/passwd',
    'vbscript:msgbox',
    'about:blank',
    'blob:https://example.com/x',
    '/relative/path',
    'not a uri',
    `https://example.com/${'a'.repeat(2000)}`,
  ])
    expect(redirectUriProblem(uri)).not.toBeNull();
});

test('the consent screen shows the redirect host, or the scheme of a native app', () => {
  expect(redirectDisplayHost('https://chatgpt.com/cb')).toBe('chatgpt.com');
  expect(redirectDisplayHost('http://127.0.0.1:5000/cb')).toBe('127.0.0.1:5000');
  expect(redirectDisplayHost('com.example.app:/cb')).toBe('com.example.app');
});

test('PKCE S256 accepts only the matching verifier', () => {
  const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  expect(challenge).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  expect(verifyPkceS256(verifier, challenge)).toBe(true);
  expect(verifyPkceS256(`${verifier.slice(0, -1)}Y`, challenge)).toBe(false);
  expect(verifyPkceS256('short', challenge)).toBe(false);
  expect(verifyPkceS256(verifier, verifier)).toBe(false);
  expect(verifyPkceS256(verifier, 'not-a-challenge')).toBe(false);
});

test('requested scopes resolve to the highest named scope and refuse unknown ones', () => {
  expect(parseRequestedScope(undefined)).toBe('read');
  expect(parseRequestedScope('')).toBe('read');
  expect(parseRequestedScope('operate')).toBe('operate');
  expect(parseRequestedScope('read admin operate')).toBe('admin');
  expect(parseRequestedScope('read  operate')).toBe('operate');
  expect(parseRequestedScope('openid')).toBeNull();
  expect(parseRequestedScope('read write')).toBeNull();
});

test('a refresh may keep or narrow the granted scope but never widen it', () => {
  expect(refreshScopeAllowed(null, 'operate')).toBe(true);
  expect(refreshScopeAllowed('read', 'operate')).toBe(true);
  expect(refreshScopeAllowed('operate', 'operate')).toBe(true);
  expect(refreshScopeAllowed('admin', 'operate')).toBe(false);
  expect(refreshScopeAllowed('bogus', 'admin')).toBe(false);
});

test('sign-in returns only to same-origin relative paths', () => {
  expect(safeNextPath('/oauth/authorize?client_id=a&state=b')).toBe(
    '/oauth/authorize?client_id=a&state=b',
  );
  expect(safeNextPath('/settings')).toBe('/settings');
  for (const value of [
    '//evil.example/path',
    '/\\evil.example',
    '\\\\evil.example',
    'https://evil.example/',
    'javascript:alert(1)',
    'settings',
    '/ok\nLocation: x',
    '',
    null,
    undefined,
    42,
  ])
    expect(safeNextPath(value)).toBeNull();
});

test('metadata documents describe the MCP resource and the authorization server', () => {
  const appUrl = 'https://orbit.example.com/ignored/path';
  expect(protectedResourceMetadata(appUrl)).toMatchObject({
    resource: 'https://orbit.example.com/api/mcp',
    authorization_servers: ['https://orbit.example.com'],
    scopes_supported: ['read', 'operate', 'admin'],
    bearer_methods_supported: ['header'],
  });
  expect(authorizationServerMetadata(appUrl)).toMatchObject({
    issuer: 'https://orbit.example.com',
    authorization_endpoint: 'https://orbit.example.com/oauth/authorize',
    token_endpoint: 'https://orbit.example.com/oauth/token',
    registration_endpoint: 'https://orbit.example.com/oauth/register',
    revocation_endpoint: 'https://orbit.example.com/oauth/revoke',
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  });
  expect(mcpResourceMetadataUrl(appUrl)).toBe(
    'https://orbit.example.com/.well-known/oauth-protected-resource/api/mcp',
  );
  expect(bearerChallenge({ resourceMetadataUrl: 'https://o/x', invalidToken: true })).toBe(
    'Bearer realm="Orbit", resource_metadata="https://o/x", scope="read", error="invalid_token"',
  );
});

test('helpers keep response parameters and names well formed', () => {
  expect(oauthRedirectUrl('https://c.example/cb?keep=1', { code: 'a b', state: undefined })).toBe(
    'https://c.example/cb?keep=1&code=a+b',
  );
  expect(parseOAuthAccessToken(`Bearer orbit_oat_${'a'.repeat(43)}`)).toBe(
    `orbit_oat_${'a'.repeat(43)}`,
  );
  expect(parseOAuthAccessToken(`Bearer orbit_pat_${'a'.repeat(43)}`)).toBeNull();
  expect(cleanDisplayName('  Chat\u0000GPT \n  connector ', 100)).toBe('Chat GPT connector');
  expect(cleanDisplayName('x'.repeat(200), 100)).toHaveLength(100);
});
