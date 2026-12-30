import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';

import {
  authorizationServerMetadata,
  bearerChallenge,
  cleanDisplayName,
  clientIdUrlProblem,
  clientMetadataCacheSeconds,
  isMetadataDocumentClientId,
  mcpResourceMetadataUrl,
  oauthRedirectUrl,
  parseClientMetadataDocument,
  parseOAuthAccessToken,
  parseRequestedScope,
  protectedResourceMetadata,
  redirectDisplayHost,
  redirectUriAllowed,
  redirectUriProblem,
  refreshScope,
  safeNextPath,
  verifyPkceS256,
} from '@/lib/oauth';
import { isPublicAddress } from '@/lib/runtime/research/urls';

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

test('a loopback redirect may use any port, and everything else must match exactly', () => {
  const published = ['http://localhost/callback', 'http://127.0.0.1/callback'];
  for (const uri of [
    'http://localhost/callback',
    'http://localhost:52004/callback',
    'http://127.0.0.1:52004/callback',
  ])
    expect(redirectUriAllowed(uri, published)).toBe(true);
  expect(redirectUriAllowed('http://[::1]:9/cb?x=1', ['http://[::1]:8080/cb?x=1'])).toBe(true);
  for (const uri of [
    'http://localhost:52004/other',
    'http://localhost:52004/callback?x=1',
    'http://[::1]:52004/callback',
    'https://localhost:52004/callback',
    'http://localhost:99999/callback',
    'http://localhost:1@evil.example/callback',
    'http://localhost.evil.example:1/callback',
    'http://evil.example/callback',
  ])
    expect(redirectUriAllowed(uri, published)).toBe(false);
  expect(redirectUriAllowed('https://app.example:444/cb', ['https://app.example/cb'])).toBe(false);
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
  expect(refreshScope(null, 'operate')).toBe('operate');
  expect(refreshScope('read', 'operate')).toBe('read');
  expect(refreshScope('operate', 'operate')).toBe('operate');
  expect(refreshScope('admin', 'operate')).toBeNull();
  expect(refreshScope('bogus', 'admin')).toBeNull();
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
    client_id_metadata_document_supported: true,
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

const orbitUrl = 'https://orbit.example.com';

test('client ID metadata URLs are canonical https URLs with a path', () => {
  expect(isMetadataDocumentClientId('https://app.example/oauth/client.json')).toBe(true);
  expect(isMetadataDocumentClientId('HTTP://app.example/x')).toBe(true);
  expect(isMetadataDocumentClientId('Qm9yYml0LWNsaWVudC1pZA')).toBe(false);
  for (const value of [
    'https://app.example/oauth/client.json',
    'https://app.example:8443/client',
    'https://sub.app.example/a/b/c',
  ])
    expect(clientIdUrlProblem(value, orbitUrl)).toBeNull();
  for (const value of [
    'http://app.example/client',
    'https://app.example',
    'https://app.example/',
    'https://user:pw@app.example/client',
    'https://app.example/client#frag',
    'https://app.example/client?x=1',
    'https://app.example/client?',
    'https://app.example/a/../client',
    'https://app.example/a/./client',
    'https://app.example/a/%2e%2e/client',
    'https://APP.example/client',
    'https://app.example:443/client',
    'https://app.example/a client',
    'https://app.example\\client',
    'https://orbit.example.com/client.json',
    'https://orbit.example.com:8443/client.json',
    `https://app.example/${'a'.repeat(2000)}`,
    'not a url',
  ])
    expect(clientIdUrlProblem(value, orbitUrl)).not.toBeNull();
});

test('fetches refuse special-use addresses, including IPv4-mapped IPv6', () => {
  for (const address of ['93.184.215.14', '1.1.1.1', '2606:4700:4700::1111'])
    expect(isPublicAddress(address)).toBe(true);
  for (const address of [
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '192.168.1.1',
    '192.0.2.1',
    '198.51.100.1',
    '203.0.113.1',
    '198.18.0.1',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '2001:db8::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:10.0.0.1',
    '64:ff9b::a00:1',
    'not-an-ip',
  ])
    expect(isPublicAddress(address)).toBe(false);
});

const clientUrl = 'https://app.example/oauth/client.json';
const validDocument = {
  client_id: clientUrl,
  client_name: '  Example\nAssistant ',
  redirect_uris: ['https://app.example/callback', 'http://127.0.0.1:3334/cb'],
  logo_uri: 'https://app.example/logo.png',
};

test('a client metadata document must match its URL and describe a public client', () => {
  expect(parseClientMetadataDocument(validDocument, clientUrl)).toEqual({
    ok: true,
    metadata: {
      clientName: 'Example Assistant',
      redirectUris: ['https://app.example/callback', 'http://127.0.0.1:3334/cb'],
    },
  });
  const accepted = [
    { token_endpoint_auth_method: 'none' },
    { token_endpoint_auth_methods_supported: ['private_key_jwt', 'none'] },
    { grant_types: ['authorization_code', 'urn:ietf:params:oauth:grant-type:device_code'] },
    { response_types: ['code', 'token'] },
  ];
  for (const extra of accepted)
    expect(parseClientMetadataDocument({ ...validDocument, ...extra }, clientUrl).ok).toBe(true);

  const refused: unknown[] = [
    null,
    [],
    'text',
    { ...validDocument, client_id: 'https://app.example/oauth/client.json/' },
    { ...validDocument, client_id: 'https://APP.example/oauth/client.json' },
    { ...validDocument, client_id: undefined },
    { ...validDocument, client_name: undefined },
    { ...validDocument, client_name: ' \n ' },
    { ...validDocument, redirect_uris: undefined },
    { ...validDocument, redirect_uris: [] },
    { ...validDocument, redirect_uris: ['javascript:alert(1)'] },
    { ...validDocument, redirect_uris: 'https://app.example/callback' },
    { ...validDocument, client_secret: 'shh' },
    { ...validDocument, client_secret_expires_at: 0 },
    { ...validDocument, token_endpoint_auth_method: 'client_secret_basic' },
    { ...validDocument, token_endpoint_auth_methods_supported: ['client_secret_post'] },
    {
      ...validDocument,
      token_endpoint_auth_methods_supported: ['private_key_jwt'],
      token_endpoint_auth_method: 'none',
    },
    { ...validDocument, grant_types: ['refresh_token'] },
    { ...validDocument, grant_types: ['client_credentials'] },
    { ...validDocument, response_types: ['token'] },
  ];
  for (const document of refused)
    expect(parseClientMetadataDocument(document, clientUrl).ok).toBe(false);
});

test('metadata documents are cached for max-age clamped to five minutes through a day', () => {
  expect(clientMetadataCacheSeconds(null)).toBe(3600);
  expect(clientMetadataCacheSeconds('public')).toBe(3600);
  expect(clientMetadataCacheSeconds('public, max-age=7200')).toBe(7200);
  expect(clientMetadataCacheSeconds('MAX-AGE=60')).toBe(300);
  expect(clientMetadataCacheSeconds('max-age=0')).toBe(300);
  expect(clientMetadataCacheSeconds('max-age=999999')).toBe(86_400);
  expect(clientMetadataCacheSeconds('max-age="600"')).toBe(600);
  expect(clientMetadataCacheSeconds('no-store')).toBe(300);
  expect(clientMetadataCacheSeconds('no-cache, max-age=7200')).toBe(300);
  expect(clientMetadataCacheSeconds('max-age=abc')).toBe(3600);
});
