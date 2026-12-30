import { afterAll, beforeAll, expect, setSystemTime, test } from 'bun:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

import {
  type OAuthClientProvider,
  UnauthorizedError,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import postgres from 'postgres';

import './shim-server-only';

import { GET as authorizationServerDocument } from '@/app/.well-known/oauth-authorization-server/route';
import {
  GET as protectedResourceDocument,
  OPTIONS as protectedResourcePreflight,
} from '@/app/.well-known/oauth-protected-resource/[[...path]]/route';
import { POST as mcp } from '@/app/api/mcp/route';
import { POST as register } from '@/app/oauth/register/route';
import { POST as revoke } from '@/app/oauth/revoke/route';
import { POST as token } from '@/app/oauth/token/route';
import { budgetDefaults } from '@/lib/budgets';
import { runAsPrincipal } from '@/lib/principal';
import { approveAuthorization, validateAuthorizationRequest } from '@/lib/server/oauth/authorize';
import type {
  ClientMetadataFetcher,
  ClientMetadataResponse,
} from '@/lib/server/oauth/client-metadata';
import { OAUTH_PENDING_CLIENT_LIMIT } from '@/lib/server/oauth/clients';
import {
  authenticateManagementBearer,
  listOAuthGrants,
  OAUTH_GRANT_REQUESTS_PER_MINUTE,
} from '@/lib/server/oauth/grants';
import { operations } from '@/lib/server/operations';
import { operationsForScope } from '@/lib/server/operations/registry';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
const appUrl = 'http://localhost:3000';
process.env.DATABASE_URL = databaseUrl;
process.env.APP_URL = appUrl;
process.env.AUTH_DISABLED = 'false';
process.env.ORBIT_ADMIN_EMAIL = 'admin@example.com';
process.env.ORBIT_ADMIN_PASSWORD = 'test-only-password-123456';
process.env.ORBIT_ENCRYPTION_KEY = 'b'.repeat(64);

const sql = postgres(databaseUrl);
const tag = randomUUID().slice(0, 8);
const admin = `oauth-admin-${tag}@example.test`;
const redirectUri = `https://claude.example/${tag}/callback`;
const resource = `${appUrl}/api/mcp`;
const clientIds: string[] = [];
const agentId = randomUUID();

beforeAll(async () => {
  const budgets = { ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null };
  await sql`
    INSERT INTO agents(id, name, mission, lifecycle, budgets)
    VALUES (${agentId}, ${`OAuth agent ${tag}`}, 'Help founders', 'shadow', ${sql.json(budgets)})
  `;
  await sql`
    INSERT INTO agent_configurations(agent_id, version, config, actor)
    SELECT ${agentId}, 1, config || ${sql.json({ name: `OAuth agent ${tag}` })}, 'test'
    FROM templates WHERE id = 'support'
  `;
});

afterAll(async () => {
  setSystemTime();
  try {
    await sql`DELETE FROM jobs WHERE payload->>'agentId' = ${agentId}`;
    await sql`DELETE FROM agent_configurations WHERE agent_id = ${agentId}`;
    await sql`DELETE FROM agents WHERE id = ${agentId}`;
    if (clientIds.length) await sql`DELETE FROM oauth_clients WHERE client_id IN ${sql(clientIds)}`;
    await sql`DELETE FROM audit WHERE actor = ${admin} OR actor LIKE ${`%${tag}%`}`;
  } finally {
    await sql.end();
  }
});

function form(path: string, params: Record<string, string>) {
  return new Request(`${appUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
}

async function registerClient(metadata: Record<string, unknown>) {
  const response = await register(
    new Request(`${appUrl}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(metadata),
    }),
  );
  const body = (await response.json()) as Record<string, unknown>;
  if (typeof body.client_id === 'string') clientIds.push(body.client_id);
  return { response, body };
}

function pkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

function authorizationParams(clientId: string, challenge: string, extra = {}) {
  return new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: `state-${tag}`,
    scope: 'operate',
    resource,
    ...extra,
  });
}

/** Client ID Metadata Documents the injected fetcher serves, by URL. */
const documents = new Map<string, () => ClientMetadataResponse>();
const fetched: string[] = [];
const fetchDocument: ClientMetadataFetcher = async (url) => {
  fetched.push(url.href);
  const respond = documents.get(url.href);
  return respond ? respond() : { status: 404, cacheControl: null, body: 'Not found' };
};
const withFetch = { allowFetch: true, fetchDocument };

function documentUrl(name: string) {
  const url = `https://tools.example/${tag}/${name}.json`;
  clientIds.push(url);
  return url;
}

function serveDocument(
  url: string,
  extra: Record<string, unknown> = {},
  cacheControl = 'max-age=600',
) {
  const body = JSON.stringify({
    client_id: url,
    client_name: `Published ${tag}`,
    redirect_uris: [redirectUri],
    ...extra,
  });
  documents.set(url, () => ({ status: 200, cacheControl, body }));
}

// The fetch limiter allows one fetch per URL per 30 seconds of wall time.
let clockSkew = 0;
const clockStart = Date.now();
function passFetchWindow() {
  clockSkew += 31_000;
  setSystemTime(new Date(clockStart + clockSkew));
}

/** Simulates the administrator approving the consent screen. */
async function consent(clientId: string, name: string, options = withFetch) {
  const { verifier, challenge } = pkce();
  const validation = await validateAuthorizationRequest(
    authorizationParams(clientId, challenge),
    appUrl,
    options,
  );
  if (validation.kind !== 'ok') throw new Error(`Unexpected ${validation.kind}`);
  const target = new URL(
    await approveAuthorization(
      admin,
      validation.request,
      { name, scope: validation.request.scope },
      appUrl,
    ),
  );
  expect(`${target.origin}${target.pathname}`).toBe(redirectUri);
  expect(target.searchParams.get('state')).toBe(`state-${tag}`);
  expect(target.searchParams.get('iss')).toBe(appUrl);
  return { code: target.searchParams.get('code') ?? '', verifier };
}

async function exchange(clientId: string, code: string, verifier: string, uri = redirectUri) {
  const response = await token(
    form('/oauth/token', {
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: uri,
      resource,
    }),
  );
  return { response, body: (await response.json()) as Record<string, unknown> };
}

function mcpRequest(accessToken: string) {
  return mcp(
    new Request(`${appUrl}/api/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }),
  );
}

async function connect(accessToken: string) {
  const client = new Client({ name: 'mcp-oauth-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${appUrl}/api/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
      fetch: (input, init) => mcp(new Request(input, init)),
    }),
  );
  return client;
}

let clientId = '';

test('metadata documents point MCP clients at Orbit', async () => {
  for (const path of [[], ['api', 'mcp']]) {
    const response = await protectedResourceDocument(new Request(appUrl), {
      params: Promise.resolve({ path }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(await response.json()).toMatchObject({
      resource,
      authorization_servers: [appUrl],
      scopes_supported: ['read', 'operate', 'admin'],
    });
  }
  const missing = await protectedResourceDocument(new Request(appUrl), {
    params: Promise.resolve({ path: ['other'] }),
  });
  expect(missing.status).toBe(404);
  expect(protectedResourcePreflight().status).toBe(204);

  const server = await authorizationServerDocument().json();
  expect(server).toMatchObject({
    issuer: appUrl,
    authorization_endpoint: `${appUrl}/oauth/authorize`,
    token_endpoint: `${appUrl}/oauth/token`,
    registration_endpoint: `${appUrl}/oauth/register`,
    revocation_endpoint: `${appUrl}/oauth/revoke`,
    code_challenge_methods_supported: ['S256'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    client_id_metadata_document_supported: true,
  });

  const challenge = await mcp(new Request(`${appUrl}/api/mcp`, { method: 'POST', body: '{}' }));
  expect(challenge.status).toBe(401);
  expect(challenge.headers.get('www-authenticate')).toBe(
    `Bearer realm="Orbit", resource_metadata="${appUrl}/.well-known/oauth-protected-resource/api/mcp", scope="read"`,
  );
});

test('registration accepts public clients with safe redirect URIs only', async () => {
  const bad = await registerClient({ redirect_uris: ['javascript:alert(1)'] });
  expect(bad.response.status).toBe(400);
  expect(bad.body.error).toBe('invalid_redirect_uri');
  const remoteHttp = await registerClient({ redirect_uris: ['http://evil.example/cb'] });
  expect(remoteHttp.body.error).toBe('invalid_redirect_uri');
  const confidential = await registerClient({
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: 'client_secret_basic',
  });
  expect(confidential.response.status).toBe(400);
  expect(confidential.body.error).toBe('invalid_client_metadata');

  const { response, body } = await registerClient({
    redirect_uris: [redirectUri],
    client_name: `  Claude\n${tag}  `,
    grant_types: ['authorization_code', 'refresh_token'],
  });
  expect(response.status).toBe(201);
  expect(body).toMatchObject({
    client_name: `Claude ${tag}`,
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: 'none',
  });
  expect(body).not.toHaveProperty('client_secret');
  clientId = String(body.client_id);
});

test('a client nobody has approved cannot use Orbit to redirect a visitor', async () => {
  const { body } = await registerClient({
    client_name: `New ${tag}`,
    redirect_uris: [redirectUri],
  });
  const { challenge } = pkce();
  const params = authorizationParams(body.client_id as string, challenge, { scope: 'openid' });
  expect((await validateAuthorizationRequest(params, appUrl)).kind).toBe('invalid');
});

test('authorization requests are validated before consent', async () => {
  // Errors return to the client only once an administrator has approved it before.
  await consent(clientId, `Approved ${tag}`);
  const { challenge } = pkce();
  const unknown = await validateAuthorizationRequest(
    authorizationParams('not-registered', challenge),
    appUrl,
  );
  expect(unknown.kind).toBe('invalid');
  const wrongRedirect = await validateAuthorizationRequest(
    authorizationParams(clientId, challenge, { redirect_uri: 'https://evil.example/cb' }),
    appUrl,
  );
  expect(wrongRedirect.kind).toBe('invalid');

  for (const [extra, error] of [
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge: '' }, 'invalid_request'],
    [{ response_type: 'token' }, 'unsupported_response_type'],
    [{ scope: 'openid' }, 'invalid_scope'],
    [{ resource: 'https://other.example/mcp' }, 'invalid_target'],
  ] as const) {
    const result = await validateAuthorizationRequest(
      authorizationParams(clientId, challenge, extra),
      appUrl,
    );
    if (result.kind !== 'redirect') throw new Error(`Expected a redirect for ${error}`);
    const url = new URL(result.url);
    expect(url.searchParams.get('error')).toBe(error);
    expect(url.searchParams.get('state')).toBe(`state-${tag}`);
    expect(url.searchParams.get('iss')).toBe(appUrl);
  }

  const defaultScope = await validateAuthorizationRequest(
    authorizationParams(clientId, challenge, { scope: '' }),
    appUrl,
  );
  expect(defaultScope.kind === 'ok' && defaultScope.request.scope).toBe('read');
});

test('a code needs the right verifier and redirect URI, and a replay revokes the grant', async () => {
  const { code, verifier } = await consent(clientId, `Replayed ${tag}`);
  const wrongVerifier = await exchange(clientId, code, pkce().verifier);
  expect(wrongVerifier.response.status).toBe(400);
  expect(wrongVerifier.body.error).toBe('invalid_grant');
  const wrongRedirect = await exchange(clientId, code, verifier, 'https://claude.example/other');
  expect(wrongRedirect.body.error).toBe('invalid_grant');
  const wrongClient = await exchange('not-registered', code, verifier);
  expect(wrongClient.response.status).toBe(401);
  expect(wrongClient.body.error).toBe('invalid_client');

  const first = await exchange(clientId, code, verifier);
  expect(first.response.status).toBe(200);
  expect(first.response.headers.get('cache-control')).toBe('no-store');
  expect(first.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'operate' });
  const accessToken = String(first.body.access_token);
  expect(accessToken).toMatch(/^orbit_oat_[A-Za-z0-9_-]{43}$/);
  expect(String(first.body.refresh_token)).toMatch(/^orbit_ort_[A-Za-z0-9_-]{43}$/);
  expect((await mcpRequest(accessToken)).status).toBe(200);

  const replay = await exchange(clientId, code, verifier);
  expect(replay.body.error).toBe('invalid_grant');
  const refused = await mcpRequest(accessToken);
  expect(refused.status).toBe(401);
  expect(refused.headers.get('www-authenticate')).toContain('error="invalid_token"');
  const [grant] = await sql`SELECT revoked_at FROM oauth_grants WHERE name = ${`Replayed ${tag}`}`;
  expect(grant?.revoked_at).not.toBeNull();

  const [stored] =
    await sql`SELECT count(*)::int AS n FROM oauth_tokens WHERE token_hash = ${accessToken}`;
  expect(stored?.n).toBe(0);
});

test('an access token reaches the scope-filtered MCP tools and audits as the grant', async () => {
  const name = `Claude ${tag}`;
  const { code, verifier } = await consent(clientId, name);
  const { body } = await exchange(clientId, code, verifier);
  const accessToken = String(body.access_token);

  const auth = await authenticateManagementBearer(`Bearer ${accessToken}`);
  expect(auth).toMatchObject({ ok: true, principal: { actor: `${name} (operate grant)` } });

  const client = await connect(accessToken);
  const tools = (await client.listTools()).tools.map((tool) => tool.name).sort();
  expect(tools).toEqual(
    operationsForScope(operations, 'operate')
      .map((operation) => operation.name)
      .sort(),
  );
  expect(tools).toContain('pause_agent');
  expect(tools.length).toBeGreaterThan(operationsForScope(operations, 'read').length);
  const paused = await client.callTool({ name: 'pause_agent', arguments: { agentId } });
  expect(paused.isError ?? false).toBe(false);
  await client.close();
  const audits = await sql`SELECT action FROM audit WHERE actor = ${`${name} (operate grant)`}`;
  expect(audits.map((row) => row.action)).toContain(
    `Changed OAuth agent ${tag} lifecycle to paused`,
  );
  const consentAudit = await sql`SELECT action FROM audit WHERE actor = ${admin}`;
  expect(consentAudit.map((row) => row.action)).toContain(
    `Connected Claude ${tag} (claude.example) as operate grant ${name}`,
  );

  const listed = await runAsPrincipal(
    { actor: 'Lister', scope: 'admin', credentialId: 'x' },
    listOAuthGrants,
  );
  const entry = listed.find((grant) => grant.name === name);
  expect(entry).toMatchObject({
    clientName: `Claude ${tag}`,
    redirectHost: 'claude.example',
    scope: 'operate',
    status: 'active',
  });
  expect(entry?.lastUsedAt).not.toBeNull();
  expect(JSON.stringify(listed)).not.toContain(accessToken);
});

test('refresh tokens rotate, and reusing a rotated one revokes the grant', async () => {
  const { code, verifier } = await consent(clientId, `Rotating ${tag}`);
  const first = await exchange(clientId, code, verifier);
  const refresh = (refreshToken: string, extra = {}) =>
    token(
      form('/oauth/token', {
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refreshToken,
        ...extra,
      }),
    );

  const widened = await refresh(String(first.body.refresh_token), { scope: 'admin' });
  expect((await widened.json()).error).toBe('invalid_scope');
  const rotated = await refresh(String(first.body.refresh_token));
  expect(rotated.status).toBe(200);
  const second = (await rotated.json()) as Record<string, string>;
  expect(second.refresh_token).not.toBe(first.body.refresh_token);
  expect((await mcpRequest(second.access_token ?? '')).status).toBe(200);

  // A narrowed refresh limits that access token only; the grant keeps what was approved.
  const narrowed = (await (
    await refresh(second.refresh_token ?? '', { scope: 'read' })
  ).json()) as {
    access_token: string;
    refresh_token: string;
    scope: string;
  };
  expect(narrowed.scope).toBe('read');
  expect(await authenticateManagementBearer(`Bearer ${narrowed.access_token}`)).toMatchObject({
    ok: true,
    principal: { scope: 'read' },
  });
  const restored = (await (await refresh(narrowed.refresh_token)).json()) as Record<string, string>;
  expect(restored.scope).toBe('operate');

  const reused = await refresh(String(first.body.refresh_token));
  expect(reused.status).toBe(400);
  expect((await reused.json()).error).toBe('invalid_grant');
  expect((await mcpRequest(second.access_token ?? '')).status).toBe(401);
  expect((await refresh(second.refresh_token ?? '')).status).toBe(400);
  const audits =
    await sql`SELECT action FROM audit WHERE actor = ${`Rotating ${tag} (operate grant)`}`;
  expect(audits.map((row) => row.action)).toContain(
    `Revoked OAuth grant Rotating ${tag} because a rotated refresh token was reused`,
  );
});

test('revocation ends the grant and the MCP endpoint challenges again', async () => {
  const { code, verifier } = await consent(clientId, `Revoked ${tag}`);
  const { body } = await exchange(clientId, code, verifier);
  const accessToken = String(body.access_token);
  expect((await mcpRequest(accessToken)).status).toBe(200);

  const foreign = await revoke(
    form('/oauth/revoke', { token: String(body.refresh_token), client_id: 'someone-else' }),
  );
  expect(foreign.status).toBe(200);
  expect((await mcpRequest(accessToken)).status).toBe(200);

  const unknown = await revoke(form('/oauth/revoke', { token: 'orbit_ort_unknown' }));
  expect(unknown.status).toBe(200);

  const revoked = await revoke(
    form('/oauth/revoke', { token: String(body.refresh_token), client_id: clientId }),
  );
  expect(revoked.status).toBe(200);
  const refused = await mcpRequest(accessToken);
  expect(refused.status).toBe(401);
  expect(refused.headers.get('www-authenticate')).toContain(
    `resource_metadata="${appUrl}/.well-known/oauth-protected-resource/api/mcp"`,
  );
});

test('a grant is rate limited like an API token', async () => {
  const { code, verifier } = await consent(clientId, `Busy ${tag}`);
  const { body } = await exchange(clientId, code, verifier);
  const header = `Bearer ${String(body.access_token)}`;
  await sql`UPDATE oauth_grants SET window_requests = ${OAUTH_GRANT_REQUESTS_PER_MINUTE - 1}, window_start = now() WHERE name = ${`Busy ${tag}`}`;
  expect(await authenticateManagementBearer(header)).toMatchObject({ ok: true });
  expect(await authenticateManagementBearer(header)).toMatchObject({ ok: false, status: 429 });
});

test('requests naming only the client_id cannot exhaust its token endpoint limit', async () => {
  const { code, verifier } = await consent(clientId, `Flooded ${tag}`);
  const { body } = await exchange(clientId, code, verifier);
  for (let i = 0; i < OAUTH_GRANT_REQUESTS_PER_MINUTE + 5; i++) {
    const response = await token(
      form('/oauth/token', {
        grant_type: 'refresh_token',
        refresh_token: `orbit_ort_${'x'.repeat(43)}`,
        client_id: clientId,
      }),
    );
    expect(response.status).toBe(400);
  }
  const refreshed = await token(
    form('/oauth/token', {
      grant_type: 'refresh_token',
      refresh_token: String(body.refresh_token),
      client_id: clientId,
    }),
  );
  expect(refreshed.status).toBe(200);

  // Heavy API use on the grant does not block its refresh.
  await sql`UPDATE oauth_grants SET window_requests = ${OAUTH_GRANT_REQUESTS_PER_MINUTE * 2}, window_start = now() WHERE name = ${`Flooded ${tag}`}`;
  const next = (await refreshed.json()) as { refresh_token: string };
  const again = await token(
    form('/oauth/token', {
      grant_type: 'refresh_token',
      refresh_token: next.refresh_token,
      client_id: clientId,
    }),
  );
  expect(again.status).toBe(200);

  // Token requests have their own limit, and reuse is still caught past it.
  await sql`UPDATE oauth_grants SET token_window_requests = 1000, token_window_start = now() WHERE name = ${`Flooded ${tag}`}`;
  const latest = (await again.json()) as { refresh_token: string };
  const limited = await token(
    form('/oauth/token', {
      grant_type: 'refresh_token',
      refresh_token: latest.refresh_token,
      client_id: clientId,
    }),
  );
  expect(limited.status).toBe(429);
  const reused = await token(
    form('/oauth/token', {
      grant_type: 'refresh_token',
      refresh_token: next.refresh_token,
      client_id: clientId,
    }),
  );
  expect(reused.status).toBe(400);
  const [grant] = await sql`SELECT revoked_at FROM oauth_grants WHERE name = ${`Flooded ${tag}`}`;
  expect(grant.revoked_at).not.toBeNull();
});

test('the MCP SDK client completes discovery, registration, consent and token exchange', async () => {
  const route = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    if (path === '/.well-known/oauth-protected-resource/api/mcp')
      return protectedResourceDocument(request, {
        params: Promise.resolve({ path: ['api', 'mcp'] }),
      });
    if (path === '/.well-known/oauth-authorization-server') return authorizationServerDocument();
    if (path === '/oauth/register') return register(request);
    if (path === '/oauth/token') return token(request);
    if (path === '/api/mcp') return mcp(request);
    return new Response('Not found', { status: 404 });
  };
  let information: OAuthClientInformationMixed | undefined;
  let tokens: OAuthTokens | undefined;
  let verifier = '';
  let authorizationUrl: URL | undefined;
  const provider: OAuthClientProvider = {
    redirectUrl: redirectUri,
    clientMetadata: { client_name: `SDK ${tag}`, redirect_uris: [redirectUri] },
    clientInformation: () => information,
    saveClientInformation: (value) => {
      information = value;
      clientIds.push(value.client_id);
    },
    tokens: () => tokens,
    saveTokens: (value) => {
      tokens = value;
    },
    redirectToAuthorization: (url) => {
      authorizationUrl = url;
    },
    saveCodeVerifier: (value) => {
      verifier = value;
    },
    codeVerifier: () => verifier,
  };

  const transport = new StreamableHTTPClientTransport(new URL(`${appUrl}/api/mcp`), {
    authProvider: provider,
    fetch: route,
  });
  const client = new Client({ name: 'mcp-oauth-sdk', version: '1.0.0' });
  await expect(client.connect(transport)).rejects.toBeInstanceOf(UnauthorizedError);
  if (!authorizationUrl) throw new Error('The SDK did not start authorization');
  expect(`${authorizationUrl.origin}${authorizationUrl.pathname}`).toBe(
    `${appUrl}/oauth/authorize`,
  );
  expect(authorizationUrl.searchParams.get('scope')).toBe('read');

  const validation = await validateAuthorizationRequest(authorizationUrl.searchParams, appUrl);
  if (validation.kind !== 'ok') throw new Error(`Unexpected ${validation.kind}`);
  const target = new URL(
    await approveAuthorization(
      admin,
      validation.request,
      { name: `SDK ${tag}`, scope: 'read' },
      appUrl,
    ),
  );
  await transport.finishAuth(target.searchParams.get('code') ?? '');
  expect(tokens?.access_token).toMatch(/^orbit_oat_/);

  const connected = new Client({ name: 'mcp-oauth-sdk', version: '1.0.0' });
  await connected.connect(
    new StreamableHTTPClientTransport(new URL(`${appUrl}/api/mcp`), {
      authProvider: provider,
      fetch: route,
    }),
  );
  const tools = (await connected.listTools()).tools.map((tool) => tool.name);
  expect(tools).toContain('list_agents');
  expect(tools).not.toContain('pause_agent');
  await connected.close();
});

test('unconsented registrations are capped by pushing out the oldest after ten minutes', async () => {
  const [{ pending }] = await sql`
    SELECT count(*)::int AS pending FROM oauth_clients
    WHERE authorized_at IS NULL AND kind = 'registered'
      AND created_at > now() - interval '24 hours'
  `;
  const filler = Array.from(
    { length: Math.max(OAUTH_PENDING_CLIENT_LIMIT - pending, 0) },
    (_, i) => ({
      client_id: `filler-${tag}-${i}`,
      client_name: `Filler ${tag}`,
      redirect_uris: [redirectUri],
      // Oldest first, all past the ten-minute protection: filler 0 is the oldest.
      created_at: new Date(Date.now() - (120 - i) * 60_000),
    }),
  );
  clientIds.push(...filler.map((row) => row.client_id));
  if (filler.length) await sql`INSERT INTO oauth_clients ${sql(filler)}`;

  // Registrations under ten minutes old are never pushed out: a full list of
  // them refuses new clients until they age.
  await sql`UPDATE oauth_clients SET created_at = now() WHERE client_id LIKE ${`filler-${tag}-%`}`;
  const refused = await registerClient({ redirect_uris: [redirectUri] });
  expect(refused.response.status).toBe(429);
  expect(refused.body.error).toBe('temporarily_unavailable');
  for (const row of filler)
    await sql`UPDATE oauth_clients SET created_at = ${row.created_at} WHERE client_id = ${row.client_id}`;

  // Once they are older, the oldest waiting one makes room.
  const accepted = await registerClient({ redirect_uris: [redirectUri] });
  expect(accepted.response.status).toBe(201);
  clientIds.push(String(accepted.body.client_id));
  const [{ waiting }] = await sql`
    SELECT count(*)::int AS waiting FROM oauth_clients
    WHERE authorized_at IS NULL AND kind = 'registered'
  `;
  expect(waiting).toBe(OAUTH_PENDING_CLIENT_LIMIT);
  expect(
    (await sql`SELECT 1 FROM oauth_clients WHERE client_id = ${`filler-${tag}-0`}`).length,
  ).toBe(0);

  // Day-old unconsented clients are pruned at the next registration.
  await sql`UPDATE oauth_clients SET created_at = now() - interval '25 hours' WHERE client_id LIKE ${`filler-${tag}-%`}`;
  const next = await registerClient({ redirect_uris: [redirectUri] });
  expect(next.response.status).toBe(201);
  clientIds.push(String(next.body.client_id));
  const [{ remaining }] = await sql`
    SELECT count(*)::int AS remaining FROM oauth_clients WHERE client_id LIKE ${`filler-${tag}-%`}
  `;
  expect(remaining).toBe(0);
  // The consented client survives pruning and eviction.
  expect((await sql`SELECT 1 FROM oauth_clients WHERE client_id = ${clientId}`).length).toBe(1);
});

test('a metadata document client is fetched only for a signed-in administrator', async () => {
  const url = documentUrl('client');
  serveDocument(url, { logo_uri: 'https://tools.example/logo.png' });
  const { challenge } = pkce();
  const anonymous = await validateAuthorizationRequest(
    authorizationParams(url, challenge),
    appUrl,
    { allowFetch: false, fetchDocument },
  );
  expect(anonymous.kind).toBe('sign_in');
  expect(fetched).not.toContain(url);
  expect((await sql`SELECT 1 FROM oauth_clients WHERE client_id = ${url}`).length).toBe(0);

  const validation = await validateAuthorizationRequest(
    authorizationParams(url, challenge),
    appUrl,
    withFetch,
  );
  if (validation.kind !== 'ok') throw new Error(`Unexpected ${validation.kind}`);
  expect(validation.request).toMatchObject({
    clientId: url,
    clientName: `Published ${tag}`,
    publisherHost: 'tools.example',
    redirectHost: 'claude.example',
  });
  expect(fetched.filter((item) => item === url)).toHaveLength(1);
  const [row] = await sql`
    SELECT kind, authorized_at, metadata_expires_at - metadata_fetched_at AS ttl
    FROM oauth_clients WHERE client_id = ${url}
  `;
  expect(row).toMatchObject({ kind: 'metadata_document', authorized_at: null });
  expect(String(row?.ttl)).toBe('00:10:00');

  // A registered client shows no publisher.
  const registered = await validateAuthorizationRequest(
    authorizationParams(clientId, challenge),
    appUrl,
  );
  expect(registered.kind === 'ok' && registered.request.publisherHost).toBeNull();
});

test('a metadata document client completes the code exchange and calls MCP', async () => {
  const url = documentUrl('client');
  const name = `Published grant ${tag}`;
  const { code, verifier } = await consent(url, name);
  const { response, body } = await exchange(url, code, verifier);
  expect(response.status).toBe(200);
  expect((await mcpRequest(String(body.access_token))).status).toBe(200);
  const refreshed = await token(
    form('/oauth/token', {
      grant_type: 'refresh_token',
      client_id: url,
      refresh_token: String(body.refresh_token),
    }),
  );
  expect(refreshed.status).toBe(200);
  const [row] = await sql`SELECT authorized_at FROM oauth_clients WHERE client_id = ${url}`;
  expect(row?.authorized_at).not.toBeNull();
  const consentAudit = await sql`SELECT action FROM audit WHERE actor = ${admin}`;
  expect(consentAudit.map((entry) => entry.action)).toContain(
    `Connected Published ${tag} (claude.example) as operate grant ${name}`,
  );
});

test('metadata document problems are shown on the page, never redirected', async () => {
  const { challenge } = pkce();
  const validate = (url: string, extra = {}) =>
    validateAuthorizationRequest(authorizationParams(url, challenge, extra), appUrl, withFetch);

  const elsewhere = await validate(documentUrl('client'), {
    redirect_uri: 'https://evil.example/cb',
  });
  expect(elsewhere).toMatchObject({ kind: 'invalid' });

  const missing = documentUrl('missing');
  expect(await validate(missing)).toMatchObject({
    kind: 'invalid',
    message: expect.stringContaining('HTTP 404'),
  });
  const unreachable = documentUrl('unreachable');
  documents.set(unreachable, () => {
    throw new Error('ECONNREFUSED');
  });
  expect(await validate(unreachable)).toMatchObject({
    kind: 'invalid',
    message: 'Orbit could not reach the client ID URL.',
  });
  // A second attempt within the window does not fetch again.
  const before = fetched.length;
  expect(await validate(unreachable)).toMatchObject({
    kind: 'invalid',
    message: expect.stringContaining('moments ago'),
  });
  expect(fetched.length).toBe(before);

  for (const [label, extra] of [
    ['mismatch', { client_id: 'https://tools.example/other.json' }],
    ['secret', { client_secret: 'shh' }],
    ['confidential', { token_endpoint_auth_method: 'client_secret_basic' }],
    ['unnamed', { client_name: undefined }],
  ] as const) {
    const url = documentUrl(label);
    serveDocument(url, extra);
    expect(await validate(url)).toMatchObject({ kind: 'invalid' });
  }
  const huge = documentUrl('huge');
  serveDocument(huge, { padding: 'x'.repeat(6000) });
  expect(await validate(huge)).toMatchObject({
    kind: 'invalid',
    message: expect.stringContaining('5 KB'),
  });
  for (const url of [
    'https://tools.example/',
    'https://tools.example/client.json?x=1',
    `${appUrl.replace('http:', 'https:')}/client.json`,
    'http://tools.example/client.json',
  ])
    expect(await validate(url)).toMatchObject({ kind: 'invalid' });
  const invalidRows = await sql`
    SELECT client_id FROM oauth_clients WHERE client_id LIKE ${`https://tools.example/${tag}/%`}
      AND client_id <> ${documentUrl('client')}
  `;
  expect(invalidRows).toHaveLength(0);
});

test('the token endpoint never fetches and refuses an unknown metadata document client', async () => {
  const url = documentUrl('never-authorized');
  serveDocument(url);
  const before = fetched.length;
  const response = await token(
    form('/oauth/token', {
      grant_type: 'authorization_code',
      client_id: url,
      code: 'x',
      code_verifier: pkce().verifier,
      redirect_uri: redirectUri,
    }),
  );
  expect(response.status).toBe(401);
  expect((await response.json()).error).toBe('invalid_client');
  expect(fetched.length).toBe(before);
});

test('a cached document is reused until it expires, then fetched again', async () => {
  const url = documentUrl('cached');
  serveDocument(url, {}, 'max-age=3600');
  const { challenge } = pkce();
  const validate = () =>
    validateAuthorizationRequest(authorizationParams(url, challenge), appUrl, withFetch);
  const count = () => fetched.filter((item) => item === url).length;

  expect((await validate()).kind).toBe('ok');
  passFetchWindow();
  expect((await validate()).kind).toBe('ok');
  expect(count()).toBe(1);

  await sql`UPDATE oauth_clients SET metadata_expires_at = now() - interval '1 second' WHERE client_id = ${url}`;
  // Within the fetch window the expired copy is still used.
  serveDocument(url, { client_name: `Renamed ${tag}` }, 'max-age=3600');
  expect((await validate()).kind).toBe('ok');
  passFetchWindow();
  const renamed = await validate();
  expect(renamed.kind === 'ok' && renamed.request.clientName).toBe(`Renamed ${tag}`);
  expect(count()).toBe(2);

  // A transient failure keeps the previously valid document.
  await sql`UPDATE oauth_clients SET metadata_expires_at = now() - interval '1 second' WHERE client_id = ${url}`;
  documents.set(url, () => ({ status: 503, cacheControl: null, body: '' }));
  passFetchWindow();
  const kept = await validate();
  expect(kept.kind === 'ok' && kept.request.clientName).toBe(`Renamed ${tag}`);
  expect(count()).toBe(3);
});

test('a refetched document that no longer matches revokes the client grants', async () => {
  const url = documentUrl('changed');
  serveDocument(url);
  const { code, verifier } = await consent(url, `Changed ${tag}`);
  const { body } = await exchange(url, code, verifier);
  const accessToken = String(body.access_token);
  expect((await mcpRequest(accessToken)).status).toBe(200);

  await sql`UPDATE oauth_clients SET metadata_expires_at = now() - interval '1 second' WHERE client_id = ${url}`;
  serveDocument(url, { client_id: `${url}.evil` });
  passFetchWindow();
  const { challenge } = pkce();
  const refused = await validateAuthorizationRequest(
    authorizationParams(url, challenge),
    appUrl,
    withFetch,
  );
  expect(refused).toMatchObject({
    kind: 'invalid',
    message: expect.stringContaining('different client_id'),
  });
  expect((await mcpRequest(accessToken)).status).toBe(401);
  const rotated = await token(
    form('/oauth/token', {
      grant_type: 'refresh_token',
      client_id: url,
      refresh_token: String(body.refresh_token),
    }),
  );
  expect(rotated.status).toBe(400);
  const audits =
    await sql`SELECT action FROM audit WHERE actor = ${`Changed ${tag} (operate grant)`}`;
  expect(audits.map((row) => row.action)).toContain(
    `Revoked OAuth grant Changed ${tag} because its client metadata document is no longer valid`,
  );
});

test('the MCP SDK client uses a client ID metadata URL instead of registering', async () => {
  const url = documentUrl('sdk');
  serveDocument(url, { client_name: `SDK document ${tag}` });
  const route = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    if (path === '/.well-known/oauth-protected-resource/api/mcp')
      return protectedResourceDocument(request, {
        params: Promise.resolve({ path: ['api', 'mcp'] }),
      });
    if (path === '/.well-known/oauth-authorization-server') return authorizationServerDocument();
    if (path === '/oauth/register') throw new Error('The SDK should not register');
    if (path === '/oauth/token') return token(request);
    if (path === '/api/mcp') return mcp(request);
    return new Response('Not found', { status: 404 });
  };
  let information: OAuthClientInformationMixed | undefined;
  let tokens: OAuthTokens | undefined;
  let verifier = '';
  let authorizationUrl: URL | undefined;
  const provider: OAuthClientProvider = {
    redirectUrl: redirectUri,
    clientMetadataUrl: url,
    clientMetadata: { client_name: `SDK document ${tag}`, redirect_uris: [redirectUri] },
    clientInformation: () => information,
    saveClientInformation: (value) => {
      information = value;
    },
    tokens: () => tokens,
    saveTokens: (value) => {
      tokens = value;
    },
    redirectToAuthorization: (value) => {
      authorizationUrl = value;
    },
    saveCodeVerifier: (value) => {
      verifier = value;
    },
    codeVerifier: () => verifier,
  };
  const transport = new StreamableHTTPClientTransport(new URL(`${appUrl}/api/mcp`), {
    authProvider: provider,
    fetch: route,
  });
  await expect(
    new Client({ name: 'mcp-oauth-cimd', version: '1.0.0' }).connect(transport),
  ).rejects.toBeInstanceOf(UnauthorizedError);
  if (!authorizationUrl) throw new Error('The SDK did not start authorization');
  expect(authorizationUrl.searchParams.get('client_id')).toBe(url);

  const validation = await validateAuthorizationRequest(
    authorizationUrl.searchParams,
    appUrl,
    withFetch,
  );
  if (validation.kind !== 'ok') throw new Error(`Unexpected ${validation.kind}`);
  expect(validation.request.publisherHost).toBe('tools.example');
  const target = new URL(
    await approveAuthorization(
      admin,
      validation.request,
      { name: `SDK document ${tag}`, scope: 'read' },
      appUrl,
    ),
  );
  await transport.finishAuth(target.searchParams.get('code') ?? '');
  expect(tokens?.access_token).toMatch(/^orbit_oat_/);
  const connected = new Client({ name: 'mcp-oauth-cimd', version: '1.0.0' });
  await connected.connect(
    new StreamableHTTPClientTransport(new URL(`${appUrl}/api/mcp`), {
      authProvider: provider,
      fetch: route,
    }),
  );
  expect((await connected.listTools()).tools.map((tool) => tool.name)).toContain('list_agents');
  await connected.close();
});

test('a native metadata document client signs in on any loopback port', async () => {
  const url = documentUrl('native');
  serveDocument(url, { redirect_uris: ['http://localhost/callback'] });
  const local = 'http://localhost:52004/callback';
  const { verifier, challenge } = pkce();
  const validate = (extra: Record<string, string>) =>
    validateAuthorizationRequest(authorizationParams(url, challenge, extra), appUrl, withFetch);

  const validation = await validate({ redirect_uri: local });
  if (validation.kind !== 'ok') throw new Error(`Unexpected ${validation.kind}`);
  expect(validation.request).toMatchObject({
    publisherHost: 'tools.example',
    redirectHost: 'localhost:52004',
    redirectIsLocal: true,
  });
  const target = await approveAuthorization(
    admin,
    validation.request,
    { name: `Native ${tag}`, scope: 'read' },
    appUrl,
  );
  const code = new URL(target).searchParams.get('code') ?? '';
  expect(target.startsWith(`${local}?`)).toBe(true);
  expect((await exchange(url, code, verifier, local)).response.status).toBe(200);

  // Approved, but an error still never reaches a port the client did not list.
  const unlisted = await validate({ redirect_uri: local, scope: 'openid' });
  expect(unlisted.kind).toBe('invalid');
  const listed = await validate({ redirect_uri: 'http://localhost/callback', scope: 'openid' });
  expect(listed.kind).toBe('redirect');
});
