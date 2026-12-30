import { afterAll, beforeAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import postgres from 'postgres';

import { budgetDefaults } from '@/lib/budgets';
import { reviewableChatConfig } from '@/lib/runtime/chat-config-proposal';
import { configSchema } from '@/lib/runtime/config';

import { migrateDatabase } from '../scripts/migrate';

/** The update runs on a database of its own, filled as the release with runs left it. */
const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
const name = `orbit_runs_${randomUUID().slice(0, 8)}`;
const target = new URL(databaseUrl);
target.pathname = `/${name}`;
const admin = postgres(databaseUrl);
const sql = postgres(target.href);
const migrations = path.resolve(import.meta.dir, '../apps/web/drizzle');

type Json = Parameters<typeof sql.json>[0];
const lifecycles = ['shadow', 'live', 'paused', 'stopped'] as const;
const ids: Record<string, string> = {};
const arrivals: Record<string, string> = {};
let jobsBefore = 0;

async function seed(
  label: string,
  {
    lifecycle = 'live',
    tools = [] as string[],
    exceptions = [] as object[],
    config = {} as object,
  } = {},
) {
  const id = randomUUID();
  ids[label] = id;
  await sql`INSERT INTO agents(id,name,mission,lifecycle,budgets,enabled_tools,tool_exceptions,approval_on_reject)
    VALUES(${id},${label},'Fixture',${lifecycle},${sql.json({ ...budgetDefaults, maxConcurrentRuns: 2, runDeadlineSeconds: 60, maxToolStepsPerRun: 8 })},
      ${sql.json(tools)},${sql.json(exceptions as Json)},'end')`;
  const settings = {
    approvalTools: ['x.reply'],
    approvalExpiresAfterHours: 4,
    approvalOnReject: 'end',
    approvalSpendCents: null,
  };
  const [version] = await sql`
    INSERT INTO agent_configurations(agent_id,version,config,actor,approval_settings)
    SELECT ${id},1,config || ${sql.json(config as Json)},'test',${sql.json(settings)}
    FROM templates WHERE id='sales' RETURNING id`;
  return { id, versionId: version.id as string };
}
type Seeded = Awaited<ReturnType<typeof seed>>;

const job = async (agent: Seeded, type: string, payload: object = {}, status = 'pending') =>
  (
    await sql`INSERT INTO jobs(type,payload,status,idempotency_key)
      VALUES(${type},${sql.json({ agentId: agent.id, ...payload })},${status},${randomUUID()}) RETURNING id`
  )[0].id as string;

async function run(agent: Seeded, status: string, channel = 'x') {
  const jobId = await job(
    agent,
    'simulation.run',
    {},
    status === 'running' ? 'claimed' : status === 'queued' ? 'pending' : 'completed',
  );
  const [row] = await sql`
    INSERT INTO simulation_runs(agent_id,configuration_id,origin,channel,input,status,result,actor,expires_at,job_id)
    VALUES(${agent.id},${agent.versionId},'channel',${channel},'Hello?',${status},
      ${sql.json({ steps: [], actions: [], error: null })},'test',now(),${jobId}) RETURNING id`;
  return row.id as string;
}

async function arrival(
  label: string,
  agent: Seeded,
  { runId = null as string | null, kind = 'mention' } = {},
) {
  const [row] = await sql`
    INSERT INTO source_events(agent_id,provider,provider_event_id,payload,text,author_id,run_id,admission_status)
    VALUES(${agent.id},'x',${randomUUID()},${sql.json({ kind })},'Hello?',${label},${runId},'admitted')
    RETURNING id`;
  arrivals[label] = row.id as string;
  return row.id as string;
}

async function intent(
  agent: Seeded,
  runId: string,
  values: { decision?: string; review?: string; payload?: object } = {},
) {
  const [row] = await sql`
    INSERT INTO action_intents(agent_id,run_id,action_type,recipients,payload,idempotency_key,decision,review_status)
    VALUES(${agent.id},${runId},'x.reply','["x:1"]',${sql.json({ draft: 'Hi.', ...values.payload } as Json)},
      ${randomUUID()},${values.decision ?? 'needs-approval'},${values.review ?? null}) RETURNING id`;
  return row.id as string;
}

async function delivery(agent: Seeded, runId: string, superseded: boolean) {
  const sourceId = randomUUID();
  await sql`INSERT INTO routine_responses(agent_id,routine_id,source_id,conversation_key,received_at,occurred_at,eligible_at,superseded_at)
    VALUES(${agent.id},'x.public-replies',${sourceId},${sourceId},now(),now(),now(),${superseded ? new Date() : null})`;
  const intentId = await intent(agent, runId, {
    decision: 'allow',
    payload: { routineResponseId: sourceId },
  });
  const jobId = await job(agent, 'channel.outbound', { intentId });
  await sql`INSERT INTO outbound_actions(agent_id,intent_id,action_type,provider,body,status,idempotency_key,job_id)
    VALUES(${agent.id},${intentId},'x.reply','x','Hi.','queued',${randomUUID()},${jobId})`;
  return { intentId, jobId };
}
const deliveries: Record<'outdated' | 'due', { intentId: string; jobId: string }> = {} as never;
let pendingIntent = '';
const direct: Record<string, string> = {};

/** A direct message as its evaluation left it, with the job that was evaluating it. */
async function directMessage(label: string, agent: Seeded, status: string, jobStatus: string) {
  const [person] = await sql`INSERT INTO people DEFAULT VALUES RETURNING id`;
  const [identity] =
    await sql`INSERT INTO person_identities(person_id,home_person_id,channel,identity_key)
    VALUES(${person.id},${person.id},'x',${randomUUID()}) RETURNING id`;
  const [thread] = await sql`
    INSERT INTO x_dm_threads(agent_id,account_id,conversation_id,peer_id,identity_id,last_message_at)
    VALUES(${agent.id},'1',${randomUUID()},'2',${identity.id},now()) RETURNING id`;
  const [message] = await sql`
    INSERT INTO x_dm_messages(thread_id,agent_id,account_id,connection_id,event_id,sender_id,body,occurred_at,status,draft)
    VALUES(${thread.id},${agent.id},'1',${randomUUID()},${randomUUID()},'2','Hello?',now(),${status},
      ${status === 'Evaluated' ? 'A saved draft.' : null}) RETURNING id`;
  direct[label] = message.id as string;
  await sql`INSERT INTO jobs(type,payload,status,idempotency_key)
    VALUES('x_dm.evaluate',${sql.json({ agentId: agent.id })},${jobStatus},${`x_dm.evaluate:${message.id}`})`;
}

beforeAll(async () => {
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const before = await mkdtemp(path.join(tmpdir(), 'orbit-runs-'));
  for (const file of await readdir(migrations))
    if (file < '0068') await cp(path.join(migrations, file), path.join(before, file));
  await migrateDatabase({ databaseUrl: target.href, migrationsDir: pathToFileURL(`${before}/`) });
  await rm(before, { recursive: true });

  // Work that was open, for agents in every state.
  for (const lifecycle of lifecycles) {
    const agent = await seed(lifecycle, { lifecycle });
    for (const status of ['queued', 'running', 'awaiting_approval', 'completed'])
      await run(agent, status, 'email');
  }
  const agent = await seed('answering', { tools: ['x.reply'] });
  await arrival('unread', agent, { runId: await run(agent, 'running') });
  await arrival('found by a search', agent, {
    runId: await run(agent, 'queued'),
    kind: 'discovery',
  });
  await arrival('answered', agent, { runId: await run(agent, 'completed') });
  const waiting = await run(agent, 'awaiting_approval');
  await arrival('awaiting review', agent, { runId: waiting });
  pendingIntent = await intent(agent, waiting, { review: 'pending' });
  await job(agent, 'channel.event', { sourceId: await arrival('intake queued', agent) });
  const sending = await run(agent, 'completed');
  deliveries.outdated = await delivery(agent, sending, true);
  deliveries.due = await delivery(agent, sending, false);

  await directMessage('queued', agent, 'Queued for evaluation', 'pending');
  await directMessage('draft saved', agent, 'Evaluated', 'claimed');
  await directMessage('given up', agent, 'Evaluated', 'dead');

  // A suggestion that also names settings this release removes.
  await sql`
    INSERT INTO simulation_runs(agent_id,configuration_id,origin,input,status,result,actor,expires_at)
    VALUES(${agent.id},${agent.versionId},'admin_chat','Read less.','completed',${sql.json({
      steps: [
        {
          stage: 'main',
          decision: {
            answer: 'Try this.',
            configChanges: [
              { field: 'xDiscoveryMaxPostsPerPoll', value: 10 },
              { field: 'instructions', value: 'Be brief.' },
              { field: 'xDiscoveryFilters', value: {} },
              { field: 'evaluatorModel', value: 'a/cheap' },
            ],
          },
        },
      ],
      actions: [],
      error: null,
    })},'ada@example.test',now())`;

  // Tools that were granted and blocked at the same time.
  const connection = `crm-${name.slice(-8)}`;
  const blocked = await seed('blocked', {
    tools: ['web.search', 'web.read', 'knowledge.search', 'people.introduce', 'treg.people.search'],
    exceptions: [
      { tool: 'web.read' },
      { tool: 'web.search', flow: 'publication' },
      { tool: 'knowledge.search', stage: 'evaluator' },
      { tool: 'treg.people.search', channel: 'email' },
      { tool: 'people.introduce', flow: 'introductions' },
      { tool: `mcp:${connection}:refund` },
      { tool: 'skill:discounts' },
    ],
  });
  const [mcp] = await sql`INSERT INTO mcp_connections(name,url,transport,tool_allowlist,actor)
    VALUES(${connection},'https://crm.example.test','http','[]','test') RETURNING id`;
  await sql`INSERT INTO agent_mcp_connections(agent_id,connection_id,tool_names)
    VALUES(${blocked.id},${mcp.id},${['lookup', 'refund']})`;
  for (const skill of ['discounts', 'greetings'])
    await sql`WITH skill AS (
        INSERT INTO skills(name,title,description,body,actor)
        VALUES(${skill},${skill},'Fixture','Fixture','test') RETURNING id)
      INSERT INTO agent_skills(agent_id,skill_id) SELECT ${blocked.id}, id FROM skill`;
  const [person] = await sql`INSERT INTO people DEFAULT VALUES RETURNING id`;
  await sql`INSERT INTO agent_introduction_recipients(agent_id,person_id,confirmation_id,address)
    VALUES(${blocked.id},${person.id},${randomUUID()},'ana@example.test')`;
  await seed('no skills', { exceptions: [{ tool: 'load_skill' }] });
  await sql`INSERT INTO agent_skills(agent_id,skill_id) SELECT ${ids['no skills']}, id FROM skills`;

  // Models as each earlier release stored them.
  await seed('early models', { config: { mainModel: 'a/main', evaluatorModel: 'a/cheap' } });
  await sql`UPDATE agent_configurations SET config=config - 'models' WHERE agent_id=${ids['early models']}`;
  await seed('models', {
    config: {
      models: {
        defaults: {
          main: { modelId: 'b/main', maxOutputTokens: 900 },
          evaluator: { modelId: 'b/cheap' },
        },
        overrides: { x: { main: { modelId: 'b/other' } } },
      },
    },
  });

  // What a new agent starts with.
  await sql`UPDATE controls SET tool_defaults='{"grant":["web.search","x.post","x.follow"],"remove":[],
    "exceptions":[{"tool":"x.post"},{"tool":"x.follow"}],"removeExceptions":[]}'`;
  await sql`UPDATE templates SET tool_defaults='{"grant":["email.send"],"remove":[],
    "exceptions":[{"tool":"email.send"}],"removeExceptions":[{"tool":"x.post"}]}' WHERE id='sales'`;

  jobsBefore = (await sql`SELECT 1 FROM jobs`).length;
  await migrateDatabase({ databaseUrl: target.href });
}, 60_000);

afterAll(async () => {
  await sql.end();
  await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.end();
});

const agent = async (label: string) => (await sql`SELECT * FROM agents WHERE id=${ids[label]}`)[0];

test('open runs end as interrupted, no agent changes state and nothing starts', async () => {
  for (const lifecycle of lifecycles) {
    expect((await agent(lifecycle)).lifecycle).toBe(lifecycle);
    const rows = await sql`SELECT status, finished_at, defer_reason FROM simulation_runs
      WHERE agent_id=${ids[lifecycle]} ORDER BY created_at, status`;
    expect(rows.map(({ status }) => status as string).toSorted()).toEqual([
      'completed',
      'interrupted',
      'interrupted',
      'interrupted',
    ]);
    for (const row of rows)
      if (row.status === 'interrupted') {
        expect(row.finished_at).not.toBeNull();
        expect(row.defer_reason).toStartWith('Orbit was updated');
      }
  }
  // Only the reply that had been decided on is still to be sent.
  const open = await sql`SELECT id FROM jobs WHERE status IN ('pending','claimed')`;
  expect(open.map(({ id }) => id as string)).toEqual([deliveries.due.jobId]);
  expect(await sql`SELECT 1 FROM jobs`).toHaveLength(jobsBefore);
  expect(await sql`SELECT 1 FROM agent_sessions WHERE status <> 'ended'`).toHaveLength(0);
});

test('a direct message whose reply was not decided yet goes back to be delivered', async () => {
  const message = async (label: string) =>
    (await sql`SELECT status, draft FROM x_dm_messages WHERE id=${direct[label]}`)[0];
  expect(await message('queued')).toEqual({ status: 'received', draft: null });
  expect(await message('draft saved')).toEqual({ status: 'received', draft: 'A saved draft.' });
  expect((await message('given up')).status).toBe('History');
});

test('a suggestion keeps what can still be changed', async () => {
  const [proposal] = await sql`SELECT p.changes, c.config FROM configuration_proposals p
    JOIN agent_configurations c ON c.id=p.base_configuration_id
    JOIN agent_sessions s ON s.id=p.session_id WHERE s.actor='ada@example.test'`;
  expect(proposal.changes).toEqual([
    { field: 'instructions', value: 'Be brief.' },
    { field: 'readingModel', value: 'a/cheap' },
  ]);
  const base = configSchema.parse({ ...proposal.config, name: 'Fixture' });
  expect(reviewableChatConfig(base, proposal.changes)?.config.instructions).toBe('Be brief.');
});

test('a post nobody answered goes back to be delivered, and only that one', async () => {
  const rows = await sql<{ id: string }[]>`SELECT id FROM source_events
    WHERE admission_status='pending' AND admission_reason IS NULL`;
  expect(rows.map(({ id }) => id).toSorted()).toEqual(
    [arrivals.unread, arrivals['intake queued']].toSorted(),
  );
});

test('a proposal stays open for its administrator, and an outdated reply is not sent', async () => {
  const [pending] = await sql`SELECT review_status FROM action_intents WHERE id=${pendingIntent}`;
  expect(pending.review_status).toBe('pending');
  const outbound = async (intentId: string) =>
    (await sql`SELECT status, reason FROM outbound_actions WHERE intent_id=${intentId}`)[0];
  expect(await outbound(deliveries.outdated.intentId)).toMatchObject({
    status: 'blocked',
    reason: 'A newer message superseded this response.',
  });
  expect((await outbound(deliveries.due.intentId)).status).toBe('queued');
});

test('a tool that was blocked everywhere is no longer granted, and the record says so', async () => {
  const row = await agent('blocked');
  const tools = row.enabled_tools as string[];
  for (const tool of ['web.read', 'people.introduce']) expect(tools).not.toContain(tool);
  // Blocked during work that no longer exists, or on one channel only.
  for (const tool of ['web.search', 'knowledge.search', 'treg.people.search'])
    expect(tools).toContain(tool);
  const [mcp] =
    await sql`SELECT tool_names FROM agent_mcp_connections WHERE agent_id=${ids.blocked}`;
  expect(mcp.tool_names).toEqual(['lookup']);
  const skills = await sql`SELECT s.name FROM agent_skills g JOIN skills s ON s.id=g.skill_id
    WHERE g.agent_id=${ids.blocked}`;
  expect(skills.map(({ name }) => name as string)).toEqual(['greetings']);
  expect(await sql`SELECT 1 FROM agent_skills WHERE agent_id=${ids['no skills']}`).toHaveLength(0);
  expect(
    await sql`SELECT 1 FROM agent_introduction_recipients WHERE agent_id=${ids.blocked}`,
  ).toHaveLength(0);
  const [note] = await sql`SELECT action FROM audit WHERE actor='system:cutover'
    AND action LIKE ${`Removed blocked tools for agent ${ids.blocked}:%`}`;
  for (const tool of ['web.read', 'people.introduce', 'refund', 'skill:discounts'])
    expect((note.action as string).split('No longer granted: ')[1]).toContain(tool);
});

test('starting tools leave out what the defaults blocked, and a template keeps what it lifted', async () => {
  const [workspace] = await sql`SELECT tool_defaults FROM controls`;
  expect(Object.keys(workspace.tool_defaults).toSorted()).toEqual(['grant', 'remove']);
  expect(workspace.tool_defaults.grant).toContain('web.search');
  for (const tool of ['x.post', 'x.follow'])
    expect(workspace.tool_defaults.grant).not.toContain(tool);
  const [template] = await sql`SELECT tool_defaults FROM templates WHERE id='sales'`;
  expect(Object.keys(template.tool_defaults).toSorted()).toEqual(['grant', 'remove']);
  expect(template.tool_defaults.grant).toContain('x.post');
  expect(template.tool_defaults.grant).not.toContain('x.follow');
  expect(template.tool_defaults.grant).not.toContain('email.send');
});

test('the screening model becomes the reading model, and channels have none of their own', async () => {
  const config = async (label: string) => {
    const [row] = await sql`SELECT config FROM agent_configurations WHERE agent_id=${ids[label]}`;
    expect(row.config).not.toHaveProperty('mainModel');
    expect(row.config).not.toHaveProperty('evaluatorModel');
    return configSchema.parse({ ...row.config, name: label }).models;
  };
  expect(await config('early models')).toEqual({
    defaults: { main: { modelId: 'a/main' }, reading: { modelId: 'a/cheap' } },
  });
  expect(await config('models')).toEqual({
    defaults: {
      main: { modelId: 'b/main', maxOutputTokens: 900 },
      reading: { modelId: 'b/cheap' },
    },
  });
  const [template] = await sql`SELECT config FROM templates WHERE id='sales'`;
  expect(Object.keys(template.config.models.defaults).toSorted()).toEqual(['main', 'reading']);
});

test('approval settings keep everything but what a refusal did to a run', async () => {
  const [version] =
    await sql`SELECT approval_settings FROM agent_configurations WHERE agent_id=${ids.live}`;
  expect(version.approval_settings).not.toHaveProperty('approvalOnReject');
  expect(version.approval_settings).toMatchObject({ approvalExpiresAfterHours: 4 });
  expect(version.approval_settings.approvalTools).toContain('x.reply');
  const { budgets } = await agent('live');
  for (const key of ['maxConcurrentRuns', 'maxToolStepsPerRun', 'runDeadlineSeconds'])
    expect(budgets).not.toHaveProperty(key);
  expect(budgets.dailyRequests).toBe(budgetDefaults.dailyRequests);
});
