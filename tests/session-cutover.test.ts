import { afterAll, beforeAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import postgres from 'postgres';

import { budgetDefaults } from '@/lib/budgets';
import { configSchema } from '@/lib/runtime/config';

import { migrateDatabase } from '../scripts/migrate';

/** The conversion runs on a database of its own, filled as it was before the cutover. */
const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
const name = `orbit_cutover_${randomUUID().slice(0, 8)}`;
const target = new URL(databaseUrl);
target.pathname = `/${name}`;
const admin = postgres(databaseUrl);
const sql = postgres(target.href);
const migrations = path.resolve(import.meta.dir, '../apps/web/drizzle');

type Json = Parameters<typeof sql.json>[0];
const dueAt = new Date('2027-03-01T09:00:00Z');
const policy = {
  timezone: 'Europe/Zagreb',
  topics: 'Audit trails',
  formatMix: 'Mostly text',
  formats: ['long'],
  preferred: { start: '09:00', end: '11:00' },
  quiet: { start: '22:00', end: '07:00' },
  weeklyMinimum: 2,
  weeklyMaximum: 4,
  dailyLimit: 2,
  spacingHours: 12,
};
const modes = ['disabled', 'approval', 'automatic', undefined] as const;
const lifecycles = ['shadow', 'live', 'paused', 'stopped'] as const;
const grants = ['x.post', 'x.reply', 'x_dm.reply', 'x.follow', 'commitments.wait_for_reply'];
const everyMode = (mode?: string) =>
  Object.fromEntries(
    ['x.publication', 'x.public-replies', 'x.discovery', 'x_dm.inbox', 'email.inbox'].map((id) => [
      id,
      { enabled: true, ...(mode && { mode }) },
    ]),
  );

let accounts = 0;
async function seed({
  lifecycle = 'live',
  versions,
  pinned,
  approvals = [],
  tools = grants,
  connection = {},
  exceptions = [],
}: {
  lifecycle?: string;
  versions: { config: object; approvals?: string[] }[];
  pinned?: number;
  approvals?: string[];
  tools?: string[];
  connection?: object | null;
  exceptions?: object[];
}) {
  const id = randomUUID();
  await sql`INSERT INTO agents(id,name,mission,lifecycle,budgets,enabled_tools,approval_tools,tool_exceptions)
    VALUES(${id},'Cutover','Fixture',${lifecycle},${sql.json(budgetDefaults)},${sql.json(tools)},
      ${sql.json(approvals)},${sql.json(exceptions as Json)})`;
  for (const [index, version] of versions.entries()) {
    const settings = version.approvals && {
      approvalTools: version.approvals,
      approvalExpiresAfterHours: 4,
      approvalOnReject: 'continue',
      approvalSpendCents: null,
    };
    const [row] =
      await sql`INSERT INTO agent_configurations(agent_id,version,config,actor,approval_settings)
      SELECT ${id},${index + 1},config || ${sql.json({ xSearchQueries: ['audit'], xDiscoveryPaused: false, ...version.config } as Json)},
        'test',${settings ? sql.json(settings) : null} FROM templates WHERE id='sales' RETURNING id`;
    if (pinned === index + 1)
      await sql`UPDATE agents SET pinned_configuration_id=${row.id} WHERE id=${id}`;
  }
  if (connection) {
    accounts += 1;
    const values = {
      agent_id: id,
      user_id: String(accounts),
      username: `cutover_${accounts}`,
      encrypted_token: 'unusable',
      dm_enabled_at: new Date(),
      dm_reply_mode: 'automatic',
      mentions_enabled: true,
      ...connection,
    };
    await sql`INSERT INTO x_reply_credentials ${sql(values)}`;
  }
  return id;
}

const agent = async (id: string) => (await sql`SELECT * FROM agents WHERE id=${id}`)[0];
const versionsOf = async (id: string) =>
  await sql`SELECT * FROM agent_configurations WHERE agent_id=${id} ORDER BY version`;
const schedulesOf = async (id: string) =>
  await sql`SELECT * FROM agent_schedules WHERE agent_id=${id} ORDER BY next_at`;

const matrix: { mode?: string; lifecycle: string; id: string }[] = [];
const ids: Record<string, string> = {};
let queued = 0;

beforeAll(async () => {
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const before = await mkdtemp(path.join(tmpdir(), 'orbit-cutover-'));
  for (const file of await readdir(migrations))
    if (file < '0071') await cp(path.join(migrations, file), path.join(before, file));
  await migrateDatabase({ databaseUrl: target.href, migrationsDir: pathToFileURL(`${before}/`) });
  await rm(before, { recursive: true });

  for (const mode of modes)
    for (const lifecycle of lifecycles)
      matrix.push({
        mode,
        lifecycle,
        id: await seed({
          lifecycle,
          versions: [{ config: { routines: everyMode(mode) } }],
          connection: { dm_reply_mode: mode ?? 'approval' },
        }),
      });
  ids.bare = await seed({ versions: [{ config: {} }], connection: null, tools: ['web.search'] });
  ids.listed = await seed({
    versions: [{ config: {} }],
    connection: null,
    tools: ['memory.search'],
  });
  ids.pinned = await seed({
    pinned: 1,
    approvals: ['treg.write.demo'],
    versions: [
      { config: { routines: everyMode('approval') }, approvals: ['treg.write.demo'] },
      { config: { routines: everyMode('automatic') }, approvals: ['x.reply'] },
    ],
  });
  ids.otherAccount = await seed({
    connection: { routine_min_version: 2 },
    versions: [{ config: { routines: everyMode('automatic') } }],
  });
  ids.silent = await seed({
    connection: { mentions_enabled: false },
    versions: [{ config: { routines: {} } }],
  });
  ids.neverRead = await seed({
    tools: ['x.post'],
    versions: [{ config: { routines: { 'x.public-replies': { enabled: true } } } }],
  });
  ids.excluded = await seed({
    versions: [{ config: { routines: everyMode('automatic') } }],
    exceptions: [
      { tool: 'x.reply', flow: 'discovery' },
      { tool: 'x.post', flow: 'publication' },
      { tool: 'email.send', flow: 'follow_up' },
      { tool: 'web.read', flow: 'replies' },
      { tool: 'commitments.wait_for_reply', channel: 'x' },
    ],
  });
  ids.publisher = await seed({
    lifecycle: 'paused',
    versions: [
      {
        config: {
          routines: {
            'x.publication': {
              enabled: true,
              mode: 'automatic',
              publishingInstructions: 'Be specific.',
              editorialPolicy: policy,
            },
            'x.public-replies': { enabled: true, mode: 'automatic', delaySeconds: 30 },
            'x_dm.inbox': { enabled: true, delaySeconds: 600 },
          },
        },
      },
    ],
  });
  const [connection] =
    await sql`SELECT connection_id FROM x_reply_credentials WHERE agent_id=${ids.publisher}`;
  await sql`INSERT INTO jobs(type,payload,available_at,idempotency_key) VALUES
    ('x.publication.opportunity',${sql.json({ agentId: ids.publisher })},${dueAt},
      ${`x.publication.opportunity:${ids.publisher}:${connection.connection_id}`}),
    ('x.publication.opportunity',${sql.json({ agentId: ids.publisher, oneOff: true })},${dueAt},'once')`;
  await sql`INSERT INTO follow_ups(agent_id,source,created_by,subject,note,due_at,status,channel,conversation_id,wait_for_event)
    VALUES(${ids.publisher},'agent','agent','Ask Ana about the pilot','She prefers mornings',${dueAt},'scheduled','email','thread-9','reply'),
      (${ids.publisher},'admin','admin@example.com','Check pricing','',${dueAt},'scheduled',NULL,NULL,NULL),
      (${ids.publisher},'agent','agent','Already done','',${dueAt},'completed',NULL,NULL,NULL)`;
  await sql`UPDATE templates SET tool_defaults='{"grant":["x.reply","commitments.wait_for_reply"],"remove":[],"exceptions":[],"removeExceptions":[]}' WHERE id='sales'`;

  queued = (await sql`SELECT 1 FROM jobs`).length;
  await migrateDatabase({ databaseUrl: target.href });
});

afterAll(async () => {
  await sql.end();
  await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.end();
});

const everyGrant = ['email.send', 'x.engage', 'x.post', 'x.reply', 'x_dm.reply'];

test('each mode becomes a grant and an approval, whatever the lifecycle', async () => {
  for (const { mode, lifecycle, id } of matrix) {
    const row = await agent(id);
    expect(row.lifecycle).toBe(lifecycle);
    const waits = row.approval_tools as string[];
    const tools = row.enabled_tools as string[];
    expect(tools).not.toContain('commitments.wait_for_reply');
    // Following was never switched on.
    expect(tools).not.toContain('x.follow');
    if (mode === 'automatic') {
      expect(waits).toEqual([]);
      expect(tools.toSorted()).toEqual(['browser.task', ...everyGrant]);
    }
    if (mode === 'approval') {
      expect(waits.toSorted()).toEqual(everyGrant);
      expect(tools.toSorted()).toEqual(['browser.task', ...everyGrant]);
    }
    // Without a mode only replies on X went out unreviewed.
    if (!mode) expect(waits.toSorted()).toEqual(['email.send', 'x.post', 'x_dm.reply']);
    if (mode === 'disabled') {
      expect(tools).toEqual(['browser.task']);
      expect(waits.toSorted()).toEqual(everyGrant);
    }
  }
});

test('an agent that could not answer on X does not start paying to read replies', async () => {
  const [version] = await versionsOf(ids.neverRead);
  expect(version.config.routines['x.public-replies'].enabled).toBe(false);
  const [connection] =
    await sql`SELECT mentions_enabled FROM x_reply_credentials WHERE agent_id=${ids.neverRead}`;
  expect(connection.mentions_enabled).toBe(false);
});

test('an agent that never had routines asks before it writes to anyone', async () => {
  const row = await agent(ids.bare);
  expect(row.approval_tools).toEqual(
    expect.arrayContaining(['email.send', 'x.post', 'x_dm.reply']),
  );
  expect(row.enabled_tools).not.toContain('x_dm.reply');
});

test('every version keeps its own approvals, so switching cannot loosen them', async () => {
  const [first, second] = await versionsOf(ids.pinned);
  expect(first.approval_settings.approvalTools.toSorted()).toEqual([
    'email.send',
    'treg.write.demo',
    'x.engage',
    'x.post',
    'x.reply',
    'x_dm.reply',
  ]);
  expect(first.approval_settings.approvalExpiresAfterHours).toBe(4);
  // A rule for replies on X covered both kinds.
  expect(second.approval_settings.approvalTools.toSorted()).toEqual(['x.engage', 'x.reply']);
  const row = await agent(ids.pinned);
  expect(row.pinned_configuration_id).toBe(first.id);
  expect(row.approval_tools.toSorted()).toEqual(first.approval_settings.approvalTools.toSorted());
});

test('permissions saved for another X account do not carry over', async () => {
  const row = await agent(ids.otherAccount);
  expect(row.approval_tools).toContain('x.post');
});

test('mentions that were not watched stay unanswered while searches go on', async () => {
  const row = await agent(ids.silent);
  expect(row.enabled_tools).not.toContain('x.reply');
  expect(row.enabled_tools).toContain('x.engage');
});

test('an excluded action is not granted, or waits when only some work excluded it', async () => {
  const row = await agent(ids.excluded);
  expect(row.enabled_tools.toSorted()).toEqual([
    'browser.task',
    'email.send',
    'x.reply',
    'x_dm.reply',
  ]);
  expect(row.approval_tools).toEqual(['email.send']);
  // A lookup that was excluded from all of the agent's own work lost its permission as well.
  const [note] = await sql`SELECT action FROM audit WHERE actor='system:cutover'
    AND action LIKE ${`Removed blocked tools for agent ${ids.excluded}:%`}`;
  expect(note.action).toEndWith('No longer granted: web.read');
});

test('answering email is an explicit permission, for whoever had it', async () => {
  expect((await agent(ids.bare)).enabled_tools.toSorted()).toEqual([
    'browser.task',
    'email.send',
    'web.search',
  ]);
  // A list that names other tools of Orbit's own never included it.
  expect((await agent(ids.listed)).enabled_tools).toEqual(['memory.search', 'browser.task']);
});

test('publishing timers, limits and guidance survive, and nothing starts', async () => {
  const [version] = await versionsOf(ids.publisher);
  const config = configSchema.parse({ ...version.config, name: 'Cutover' });
  expect(config.timeZone).toBe('Europe/Zagreb');
  expect(config.limits).toEqual({
    responseDelaySeconds: 600,
    quietHours: policy.quiet,
    maxPostsPerDay: 2,
    postSpacingHours: 12,
  });
  expect(config.routines?.['x.publication']).toEqual({
    enabled: true,
    publishingInstructions: 'Be specific.',
    editorialPolicy: {
      topics: 'Audit trails',
      formatMix: 'Mostly text',
      formats: ['long'],
      preferred: policy.preferred,
      weeklyMinimum: 2,
      weeklyMaximum: 4,
    },
  });
  const rows = await schedulesOf(ids.publisher);
  expect(rows.map((row) => row.next_at.toISOString())).toEqual(Array(4).fill(dueAt.toISOString()));
  expect(rows.find((row) => row.cadence)).toMatchObject({
    owner: 'administrator',
    routine_id: 'x.publication',
    cadence: { every: 'hours', hours: 56 },
  });
  const ana = rows.find((row) => row.text.includes('Ana'));
  expect(ana).toMatchObject({ owner: 'agent', cadence: null });
  expect(ana?.text).toContain('She prefers mornings');
  expect(ana?.text).toContain('thread-9');
  expect(rows.find((row) => row.text.includes('pricing'))?.owner).toBe('administrator');
  const history = await sql`SELECT status, note FROM follow_ups WHERE agent_id=${ids.publisher}`;
  expect(history.map((row) => row.status).toSorted()).toEqual([
    'cancelled',
    'cancelled',
    'completed',
  ]);

  expect((await agent(ids.publisher)).lifecycle).toBe('paused');
  expect(await sql`SELECT 1 FROM jobs WHERE status IN ('pending','claimed')`).toHaveLength(0);
  expect(await sql`SELECT 1 FROM jobs`).toHaveLength(queued);
  expect(await sql`SELECT 1 FROM agent_sessions`).toHaveLength(0);
});

test('starting tools offer the new permission and drop commitments', async () => {
  const [row] = await sql`SELECT tool_defaults FROM templates WHERE id='sales'`;
  expect(row.tool_defaults.grant).toEqual(['x.reply', 'x.engage']);
  const [workspace] = await sql`SELECT tool_defaults FROM controls`;
  expect(workspace.tool_defaults.grant).toContain('email.send');
});
