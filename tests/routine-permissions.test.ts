import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

const actor = 'routine-permissions@example.test';
mock.module('@/lib/auth', () => ({
  checkOrigin: async () => undefined,
  requireAdmin: async () => actor,
}));
mock.module('next/cache', () => ({ revalidatePath: () => undefined }));

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
process.env.DATABASE_URL = databaseUrl;
const sql = postgres(databaseUrl);
const { saveRoutine } = await import('@/actions/routines');
const { saveXPublicMaterial } = await import('@/lib/server/x-reply-connection');
const { budgetDefaults } = await import('@/lib/budgets');

const ids: string[] = [];
let agentId = '';
let connectionId = '';
const query = JSON.stringify([{ query: 'audit trail' }]);

beforeEach(async () => {
  agentId = randomUUID();
  ids.push(agentId);
  const [template] = await sql`SELECT config FROM templates WHERE id='sales'`;
  await sql`INSERT INTO agents(id,name,mission,lifecycle,budgets,enabled_tools)
    VALUES(${agentId},'Permissions fixture','Fixture','live',${sql.json(budgetDefaults)},'[]')`;
  await sql`INSERT INTO agent_configurations(agent_id,version,config,actor) VALUES(${agentId},1,
    ${sql.json({ ...template!.config, name: 'Permissions fixture', xDiscoveryPaused: false, xSearchQueries: ['audit trail'], routines: {} })},${actor})`;
  const [connection] =
    await sql`INSERT INTO x_reply_credentials(agent_id,user_id,username,encrypted_token,dm_enabled_at,dm_reply_mode)
    VALUES(${agentId},${String(Math.floor(Math.random() * 1e12))},'permissions_fixture','unusable',now(),'automatic')
    RETURNING connection_id`;
  connectionId = connection!.connection_id;
});

afterAll(async () => {
  for (const id of ids) {
    await sql`DELETE FROM jobs WHERE payload->>'agentId'=${id}`;
    await sql`DELETE FROM x_reply_credentials WHERE agent_id=${id}`;
    await sql`UPDATE agents SET pinned_configuration_id=NULL WHERE id=${id}`;
    await sql`DELETE FROM agent_configurations WHERE agent_id=${id}`;
    await sql`DELETE FROM agents WHERE id=${id}`;
  }
  await sql`DELETE FROM audit WHERE actor=${actor}`;
  await sql.end();
});

async function agentNow() {
  const [agent] = await sql`SELECT enabled_tools FROM agents WHERE id=${agentId}`;
  const [latest] = await sql`SELECT version, config FROM agent_configurations
    WHERE agent_id=${agentId} ORDER BY version DESC LIMIT 1`;
  return {
    tools: agent!.enabled_tools as string[],
    version: latest!.version as number,
    routines: latest!.config.routines as Record<string, { mode?: string }>,
  };
}

async function save(routineId: string, choice: string, fields: Record<string, string> = {}) {
  const form = new FormData();
  const { version } = await agentNow();
  const values = {
    agentId,
    version: String(version),
    routineId,
    choice,
    mode: 'automatic',
    delaySeconds: '60',
    intervalMinutes: '15',
    intervalHours: '24',
    publishingInstructions: '',
    strategy: '',
    cleanup: '',
    target: '100',
    cap: '200',
    xSearchQuerySettings: query,
    xDiscoveryFilters: '{}',
    xDiscoveryMaxPostsPerPoll: '10',
    ...fields,
  };
  for (const [name, value] of Object.entries(values)) form.set(name, value);
  const result = await saveRoutine(form);
  expect(result.error).toBeUndefined();
  return result;
}
const chosen = { chosen: 'on' };

test('changing a setting never gives permission to send', async () => {
  await save('x.discovery', 'auto', { intervalMinutes: '30' });
  await save('x.public-replies', 'auto');
  await save('x.publication', 'auto');
  expect((await agentNow()).tools).toEqual([]);
});

test('allowing one reply routine makes the other one ask first', async () => {
  await save('x.public-replies', 'ask', chosen);
  const { tools, routines } = await agentNow();
  expect(tools).toEqual(['x.reply']);
  expect(routines['x.public-replies']?.mode).toBe('approval');
  expect(routines['x.discovery']?.mode).toBe('approval');
  // Once both may reply, each choice stands on its own.
  await save('x.discovery', 'auto', chosen);
  await save('x.public-replies', 'ask', chosen);
  expect((await agentNow()).routines['x.discovery']?.mode).toBe('automatic');
});

test('switching off the last routine that needs a permission takes it back', async () => {
  await save('x.public-replies', 'ask', chosen);
  await save('x.discovery', 'ask', chosen);
  await save('x.public-replies', 'off', chosen);
  expect((await agentNow()).tools).toEqual(['x.reply']);
  await save('x.discovery', 'read', chosen);
  expect((await agentNow()).tools).toEqual([]);
  await save('x.publication', 'ask', chosen);
  expect((await agentNow()).tools).toEqual(['x.post']);
  await save('x.publication', 'off', chosen);
  expect((await agentNow()).tools).toEqual([]);
});

test('a version that is not running gives no permission to the one that is', async () => {
  await sql`UPDATE agents SET pinned_configuration_id=(
    SELECT id FROM agent_configurations WHERE agent_id=${agentId}) WHERE id=${agentId}`;
  expect((await save('x.public-replies', 'ask', chosen)).notice).toContain('older one');
  expect((await agentNow()).tools).toEqual([]);
});

test('changing the pace of direct messages does not switch them back on', async () => {
  await sql`UPDATE x_reply_credentials SET dm_enabled_at=NULL WHERE agent_id=${agentId}`;
  await save('x_dm.inbox', 'auto', { delaySeconds: '120' });
  const [connection] =
    await sql`SELECT dm_enabled_at FROM x_reply_credentials WHERE agent_id=${agentId}`;
  expect(connection!.dm_enabled_at).toBeNull();
});

test('following starts with both suggestions and keeps a deliberate no', async () => {
  await save('x.following', 'ask', chosen);
  expect((await agentNow()).tools.toSorted()).toEqual(['x.follow', 'x.unfollow']);
  await save('x.following', 'ask', { suggestUnfollows: 'on', suggestFollowsWas: 'on' });
  expect((await agentNow()).tools).toEqual(['x.unfollow']);
  // Another setting leaves both alone, whatever its page still showed.
  await save('x.following', 'ask', { suggestFollows: 'on' });
  expect((await agentNow()).tools).toEqual(['x.unfollow']);
});

test('saving public facts leaves the planned post where it is', async () => {
  const at = new Date(Date.now() + 600_000);
  const [job] = await sql`INSERT INTO jobs(type,payload,status,available_at,idempotency_key)
    VALUES('x.publication.opportunity',${sql.json({ agentId, connectionId })},'pending',${at},
      ${`x.publication.opportunity:${agentId}:${connectionId}`}) RETURNING id`;
  expect(
    await saveXPublicMaterial(actor, agentId, connectionId, 'We launch in May.'),
  ).toHaveProperty('message');
  const [after] = await sql`SELECT status, available_at FROM jobs WHERE id=${job!.id}`;
  expect(after).toEqual({ status: 'pending', available_at: at });
});
