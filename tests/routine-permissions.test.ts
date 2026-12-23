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
  const [agent] = await sql`SELECT enabled_tools, approval_tools FROM agents WHERE id=${agentId}`;
  const [latest] = await sql`SELECT version, config, approval_settings FROM agent_configurations
    WHERE agent_id=${agentId} ORDER BY version DESC LIMIT 1`;
  return {
    tools: agent!.enabled_tools as string[],
    asks: agent!.approval_tools as string[],
    version: latest!.version as number,
    config: latest!.config,
    saved: latest!.approval_settings?.approvalTools as string[] | undefined,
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
    timeZone: 'UTC',
    responseDelaySeconds: '60',
    quietStart: '',
    quietEnd: '',
    maxPostsPerDay: '',
    postSpacingHours: '',
    publishingInstructions: '',
    strategy: '',
    cleanup: '',
    target: '100',
    cap: '200',
    xSearchQuerySettings: query,
    xDiscoveryPaused: 'false',
    ...fields,
  };
  for (const [name, value] of Object.entries(values)) form.set(name, value);
  const result = await saveRoutine(form);
  expect(result.error).toBeUndefined();
  return result;
}
const chosen = { chosen: 'on' };

test('changing a setting never gives permission to send', async () => {
  await save('x.discovery', 'auto');
  await save('x.public-replies', 'auto', { responseDelaySeconds: '120' });
  await save('x.publication', 'auto', { maxPostsPerDay: '2', postSpacingHours: '4' });
  const { tools, config } = await agentNow();
  expect(tools).toEqual([]);
  expect(config.limits).toMatchObject({
    responseDelaySeconds: 60,
    maxPostsPerDay: 2,
    postSpacingHours: 4,
  });
});

test('each kind of reply is allowed and reviewed by its own choice', async () => {
  await save('x.public-replies', 'ask', chosen);
  let now = await agentNow();
  expect(now.tools).toEqual(['x.reply']);
  expect(now.asks).toContain('x.reply');
  expect(now.saved).toEqual(now.asks);
  await save('x.discovery', 'auto', chosen);
  now = await agentNow();
  expect(now.tools.toSorted()).toEqual(['x.engage', 'x.reply']);
  expect(now.asks).toContain('x.reply');
  expect(now.asks).not.toContain('x.engage');
});

test('switching off or only reading takes the permission back', async () => {
  await save('x.public-replies', 'ask', chosen);
  await save('x.discovery', 'ask', chosen);
  await save('x.public-replies', 'read', chosen);
  let now = await agentNow();
  expect(now.tools).toEqual(['x.engage']);
  expect(now.config.routines['x.public-replies'].enabled).toBe(true);
  await save('x.public-replies', 'off', chosen);
  await save('x.discovery', 'off', chosen);
  now = await agentNow();
  expect(now.tools).toEqual([]);
  expect(now.config.routines['x.public-replies'].enabled).toBe(false);
  expect(now.config.xDiscoveryPaused).toBe(true);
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
  await save('x_dm.inbox', 'auto', { responseDelaySeconds: '120' });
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

test('saving public facts leaves the reminder to post where it is', async () => {
  const at = new Date(Date.now() + 600_000);
  const [schedule] =
    await sql`INSERT INTO agent_schedules(agent_id,owner,routine_id,text,next_at,created_by)
    VALUES(${agentId},'administrator','x.publication','Write a post.',${at},${actor}) RETURNING id`;
  expect(
    await saveXPublicMaterial(actor, agentId, connectionId, 'We launch in May.'),
  ).toHaveProperty('message');
  const [after] = await sql`SELECT next_at FROM agent_schedules WHERE id=${schedule!.id}`;
  expect(after!.next_at).toEqual(at);
});
