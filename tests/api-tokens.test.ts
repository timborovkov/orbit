import { afterAll, beforeAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { runAsPrincipal } from '@/lib/principal';
import {
  API_TOKEN_REQUESTS_PER_MINUTE,
  authenticateBearer,
  createApiToken,
  hashApiToken,
  listApiTokens,
  revokeApiToken,
} from '@/lib/server/api-tokens';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
const sql = postgres(databaseUrl);
const admin = 'api-tokens-admin@example.test';
const run = randomUUID().slice(0, 8);
const tokenIds: string[] = [];
const previousDatabaseUrl = process.env.DATABASE_URL;

beforeAll(() => {
  process.env.DATABASE_URL = databaseUrl;
});

afterAll(async () => {
  if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousDatabaseUrl;
  try {
    if (tokenIds.length) await sql`delete from api_tokens where id in ${sql(tokenIds)}`;
    await sql`delete from audit where actor = ${admin}`;
  } finally {
    await sql.end();
  }
});

async function create(name: string, scope: 'read' | 'operate' | 'admin' = 'read') {
  const result = await createApiToken(admin, { name: `${name} ${run}`, scope, expiresInDays: 30 });
  if ('error' in result) throw new Error(result.error);
  tokenIds.push(result.row.id);
  return result;
}

test('creation returns the plaintext once and stores only its hash', async () => {
  const { token, row } = await create('Laptop CLI', 'operate');
  const [stored] = await sql<
    Record<string, unknown>[]
  >`select * from api_tokens where id = ${row.id}`;
  expect(stored?.token_hash).toBe(hashApiToken(token));
  expect(Object.values(stored ?? {})).not.toContain(token);
  expect(token.startsWith(String(stored?.display_prefix))).toBe(true);
  expect(row).not.toHaveProperty('tokenHash');
  const days = ((row.expiresAt.getTime() - row.createdAt.getTime()) / 86_400_000).toFixed(0);
  expect(days).toBe('30');

  const listed = await runAsPrincipal(
    { actor: 'Lister (API token)', scope: 'admin', credentialId: 'x' },
    listApiTokens,
  );
  const entry = listed.find((item) => item.id === row.id);
  expect(entry?.status).toBe('active');
  expect(JSON.stringify(listed)).not.toContain(hashApiToken(token));

  const audits = await sql`select action from audit where actor = ${admin}`;
  expect(audits.map((entry) => entry.action)).toContain(
    `Created operate API token Laptop CLI ${run}`,
  );

  const duplicate = await createApiToken(admin, {
    name: `Laptop CLI ${run}`,
    scope: 'read',
    expiresInDays: 30,
  });
  expect(duplicate).toEqual({ error: 'An active token already has that name.' });
});

test('a valid token authenticates as its principal and records use', async () => {
  const { token, row } = await create('Script', 'admin');
  const result = await authenticateBearer(`Bearer ${token}`);
  expect(result).toEqual({
    ok: true,
    principal: {
      actor: `Script ${run} (API token ${row.displayPrefix}…)`,
      scope: 'admin',
      credentialId: row.id,
    },
  });
  const [stored] = await sql`select last_used_at from api_tokens where id = ${row.id}`;
  expect(stored?.last_used_at).toBeInstanceOf(Date);
});

test('missing, unknown, expired and revoked tokens are refused with 401', async () => {
  expect(await authenticateBearer(null)).toMatchObject({ ok: false, status: 401 });
  const unknown = (await create('Unknown')).token.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
  expect(await authenticateBearer(`Bearer ${unknown}`)).toMatchObject({ ok: false, status: 401 });

  const expired = await create('Expired');
  await sql`update api_tokens set expires_at = now() - interval '1 second' where id = ${expired.row.id}`;
  expect(await authenticateBearer(`Bearer ${expired.token}`)).toMatchObject({
    ok: false,
    status: 401,
  });

  const revoked = await create('Revoked');
  expect(await authenticateBearer(`Bearer ${revoked.token}`)).toMatchObject({ ok: true });
  expect(await revokeApiToken(admin, revoked.row.id)).toBe(true);
  expect(await revokeApiToken(admin, revoked.row.id)).toBe(false);
  expect(await authenticateBearer(`Bearer ${revoked.token}`)).toMatchObject({
    ok: false,
    status: 401,
  });
  const audits = await sql`
    select action from audit where actor = ${admin} and action = ${`Revoked API token Revoked ${run}`}
  `;
  expect(audits.length).toBe(1);

  // A revoked name can be reused for a new token.
  await create('Revoked');
});

test('requests over the per-minute limit get 429 until the window restarts', async () => {
  const { token, row } = await create('Busy');
  await sql`update api_tokens set window_requests = ${API_TOKEN_REQUESTS_PER_MINUTE - 1}, window_start = now() where id = ${row.id}`;
  expect(await authenticateBearer(`Bearer ${token}`)).toMatchObject({ ok: true });
  expect(await authenticateBearer(`Bearer ${token}`)).toMatchObject({ ok: false, status: 429 });
  await sql`update api_tokens set window_start = now() - interval '61 seconds' where id = ${row.id}`;
  expect(await authenticateBearer(`Bearer ${token}`)).toMatchObject({ ok: true });
  const [stored] = await sql`select window_requests from api_tokens where id = ${row.id}`;
  expect(stored?.window_requests).toBe(1);
});
