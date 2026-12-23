import { afterAll, beforeAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import './shim-server-only';

import { budgetDefaults } from '@/lib/budgets';
import { closeDb, db } from '@/lib/db';
import type { Scope } from '@/lib/principal';
import type { AgentConfig } from '@/lib/runtime/config';
import { limitDelay, postLimitRefusal } from '@/lib/runtime/outbound/limits';
import { MAX_SCHEDULES } from '@/lib/runtime/schedules/store';
import { encryptCredential } from '@/lib/runtime/secrets';
import { reconcileMissions } from '@/lib/runtime/sessions/mission';
import { createAgentFromTemplate } from '@/lib/server/agents-mutations';
import { persistLifecycle } from '@/lib/server/lifecycle-mutations';
import { operations } from '@/lib/server/operations';
import { runOperation } from '@/lib/server/operations/registry';
import { reviewProposedAction } from '@/lib/server/policy-mutations';
import { lockConfiguration, saveNextConfiguration } from '@/lib/server/workspace-mutations';

import { act, inbox, mission, openSession } from './session-harness';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
process.env.DATABASE_URL = databaseUrl;
process.env.APP_URL = 'http://localhost:3000';
process.env.AUTH_DISABLED = 'false';
process.env.ORBIT_ADMIN_EMAIL = 'admin@example.com';
process.env.ORBIT_ADMIN_PASSWORD = 'test-only-password-123456';
process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
delete process.env.OPENROUTER_API_KEY;

const sql = postgres(databaseUrl);
const agentIds: string[] = [];
const actor = 'mission@example.com';
const hour = 3_600_000;

beforeAll(async () => {
  // Agents left by other suites would be started here as well.
  await sql`UPDATE agents SET lifecycle='stopped' WHERE lifecycle IN ('shadow','live')`;
});
afterAll(async () => {
  for (const id of agentIds) await persistLifecycle(actor, id, 'stopped');
  await sql.end();
  await closeDb();
});

async function seed(
  options: {
    lifecycle?: string;
    config?: Partial<AgentConfig>;
    mission?: string;
    key?: boolean;
    approvals?: string[];
    tools?: string[];
  } = {},
) {
  const id = randomUUID();
  agentIds.push(id);
  const text = options.mission ?? 'Help builders';
  await sql`INSERT INTO agents(id, name, mission, lifecycle, budgets, enabled_tools, approval_tools)
    VALUES (${id}, 'Mission', ${text}, ${options.lifecycle ?? 'shadow'},
      ${sql.json({ ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null })},
      ${sql.json(options.tools ?? [])}, ${sql.json(options.approvals ?? [])})`;
  const [version] = await sql`
    INSERT INTO agent_configurations(agent_id, version, config, actor)
    SELECT ${id}, 1, config || ${sql.json({ name: 'Mission', mission: text, ...options.config } as Parameters<typeof sql.json>[0])}, 'test'
    FROM templates WHERE id='support' RETURNING id`;
  if (options.key !== false)
    await sql`INSERT INTO agent_credentials VALUES (${id}, ${encryptCredential(id, 'fixture')})`;
  return { id, configurationId: version.id as string };
}

const missions = async (agentId: string) =>
  await sql`SELECT * FROM agent_sessions WHERE agent_id=${agentId} AND kind='mission'`;
const schedules = async (agentId: string) =>
  await sql`SELECT * FROM agent_schedules WHERE agent_id=${agentId} ORDER BY next_at`;
const change = async (agentId: string, values: Partial<AgentConfig>) =>
  await db().transaction(async (tx) => {
    const current = (await lockConfiguration(tx, agentId))!;
    await saveNextConfiguration(tx, actor, current, { ...current.config, ...values });
  });

async function call(name: string, input: Record<string, unknown>, scope: Scope = 'operate') {
  const result = await runOperation(
    { actor, scope, credentialId: 'test' },
    operations,
    name,
    input,
  );
  if (!result.ok) throw new Error(result.message);
  return result.data;
}

test('only agents that may work and can work have a mission, and nobody starts it', async () => {
  const active = [await seed(), await seed({ lifecycle: 'live' })];
  const idle = [
    await seed({ lifecycle: 'paused' }),
    await seed({ lifecycle: 'stopped' }),
    await seed({ mission: ' ' }),
    await seed({ key: false }),
  ];
  await reconcileMissions();
  await reconcileMissions();
  for (const { id } of active) {
    const [session, ...others] = await missions(id);
    expect(others).toHaveLength(0);
    expect((await inbox(sql, session.id, 'agent.started')).length).toBe(1);
    expect(
      await sql`SELECT id FROM jobs WHERE payload->>'sessionId'=${session.id} AND status='pending'`,
    ).toHaveLength(1);
  }
  for (const { id } of idle) {
    expect(await missions(id)).toHaveLength(0);
    expect(await sql`SELECT id FROM jobs WHERE payload->>'agentId'=${id}`).toHaveLength(0);
  }
});

test('creating an agent with a key at hand starts its mission in Practice', async () => {
  process.env.OPENROUTER_API_KEY = 'fixture';
  try {
    const created = await createAgentFromTemplate(actor, 'support', {
      name: 'Created',
      mission: 'Answer questions',
    });
    if (!created.ok) throw new Error('not created');
    agentIds.push(created.agentId);
    expect(await missions(created.agentId)).toHaveLength(1);
    const [agent] = await sql`SELECT * FROM agents WHERE id=${created.agentId}`;
    expect(agent).toMatchObject({ lifecycle: 'shadow' });
    expect(agent.approval_tools).toEqual(['email.send', 'x.post', 'x_dm.reply']);
  } finally {
    delete process.env.OPENROUTER_API_KEY;
  }
});

test('a lifecycle change starts, tells, holds and ends the mission', async () => {
  const agent = await seed({ lifecycle: 'paused' });
  await persistLifecycle(actor, agent.id, 'shadow');
  const [session] = await missions(agent.id);
  await sql`UPDATE agents SET lifecycle='live' WHERE id=${agent.id}`;
  await persistLifecycle(actor, agent.id, 'shadow');
  expect(await inbox(sql, session.id, 'lifecycle.changed')).toHaveLength(1);

  await persistLifecycle(actor, agent.id, 'paused');
  await reconcileMissions();
  expect(
    await sql`SELECT id FROM jobs WHERE payload->>'sessionId'=${session.id} AND status='pending'`,
  ).toHaveLength(0);

  await persistLifecycle(actor, agent.id, 'stopped');
  await reconcileMissions();
  expect((await missions(agent.id))[0]).toMatchObject({ status: 'sleeping', job_id: null });
  await persistLifecycle(actor, agent.id, 'shadow');
  const [again, ...others] = await missions(agent.id);
  expect(others).toHaveLength(0);
  expect(again.id).toBe(session.id);
  expect(again.job_id).not.toBeNull();
});

test('the mission hears what changed in its configuration, and only once it is active', async () => {
  const agent = await seed();
  const session = await mission(agent.id);
  await change(agent.id, { instructions: 'Never use hashtags' });
  const [event] = await inbox(sql, session, 'configuration.changed');
  expect(event).toMatchObject({ source: 'orbit' });
  expect(event.body).toContain('your instructions');
  expect(event.body).not.toContain('your mission');

  await change(agent.id, { instructions: 'Never use hashtags' });
  expect(await inbox(sql, session, 'configuration.changed')).toHaveLength(1);

  await sql`UPDATE agents SET pinned_configuration_id=${agent.configurationId} WHERE id=${agent.id}`;
  await change(agent.id, { mission: 'Something else' });
  expect(await inbox(sql, session, 'configuration.changed')).toHaveLength(1);
});

test('an administrator writes to the agent, who reads it as theirs', async () => {
  const agent = await seed();
  await call('message_agent', { agentId: agent.id, text: 'Focus on pricing questions' });
  const [session] = await missions(agent.id);
  const [posted] = await inbox(sql, session.id, 'message');
  expect(posted).toMatchObject({ source: 'administrator', body: 'Focus on pricing questions' });
  const { requests } = await act(sql, session.id);
  expect(JSON.stringify(requests[0].messages)).toContain('Focus on pricing questions');
  await expect(call('message_agent', { agentId: agent.id, text: 'Hi' }, 'read')).rejects.toThrow();

  await persistLifecycle(actor, agent.id, 'paused');
  expect(await call('message_agent', { agentId: agent.id, text: 'Later' })).toEqual({
    message: 'Sent. Mission reads it when you resume it.',
  });
  await persistLifecycle(actor, agent.id, 'stopped');
  await expect(call('message_agent', { agentId: agent.id, text: 'Gone' })).rejects.toThrow(
    'stopped',
  );
});

test('the agent keeps its own schedules and only sees the administrator’s', async () => {
  const agent = await seed({ config: { timeZone: 'Europe/Zagreb' } });
  const session = await mission(agent.id);
  const theirs = (await call('create_schedule', {
    agentId: agent.id,
    text: 'Weekly review',
    repeat: { every: 'week', days: [1], time: '09:00' },
  })) as { scheduleId: string };
  const { results } = await act(
    sql,
    session,
    [
      ['create_schedule', { text: 'Ask Ana again', at: '2099-05-04T09:00:00+02:00' }],
      ['create_schedule', { text: 'Too often', repeat: { every: 'hours', hours: 0 } }],
      ['create_schedule', { text: 'Too late', at: '2020-05-04T09:00:00+02:00' }],
      ['delete_schedule', { scheduleId: theirs.scheduleId }],
      [
        'update_schedule',
        {
          scheduleId: theirs.scheduleId,
          text: 'Mine now',
          repeat: { every: 'day', time: '08:00' },
        },
      ],
    ],
    [['list_schedules', {}]],
  );
  expect(results[0]).toMatchObject({ owner: 'you', next: '2099-05-04T07:00:00.000Z' });
  expect(results[1]).toHaveProperty('error');
  expect(results.slice(2, 5)).toEqual([
    { error: 'Choose a time in the future.' },
    { error: 'Schedule not found.' },
    { error: 'Schedule not found.' },
  ]);
  expect(
    (results[5].schedules as { owner: string }[]).map(({ owner }) => owner).toSorted(),
  ).toEqual(['administrator', 'you']);
  const own = (await schedules(agent.id)).find(({ owner }) => owner === 'agent')!;
  await expect(call('delete_schedule', { agentId: agent.id, scheduleId: own.id })).rejects.toThrow(
    'not found',
  );

  await sql`INSERT INTO agent_schedules(agent_id, owner, text, next_at, created_by)
    SELECT ${agent.id}, 'agent', 'More', now() + interval '1 day', 'agent'
    FROM generate_series(2, ${MAX_SCHEDULES})`;
  const full = await act(sql, session, [
    ['create_schedule', { text: 'One more', at: '2099-05-04T09:00:00+02:00' }],
  ]);
  expect(full.results[0]).toEqual({
    error: `There are already ${MAX_SCHEDULES} schedules. Remove one first.`,
  });
});

test('a test session changes no schedule', async () => {
  const agent = await seed();
  const session = await openSession(agent);
  const { results } = await act(sql, session, [
    ['create_schedule', { text: 'Test', at: '2099-05-04T09:00:00Z' }],
  ]);
  expect(results[0]).toMatchObject({ status: 'suppressed' });
  expect(await schedules(agent.id)).toHaveLength(0);
});

test('a missed reminder arrives once, and only when the agent works', async () => {
  const agent = await seed({ lifecycle: 'paused' });
  await sql`INSERT INTO agent_schedules(agent_id, owner, text, cadence, next_at, created_by) VALUES
    (${agent.id}, 'administrator', 'Post something', ${sql.json({ every: 'hours', hours: 1 })}, now() - interval '5 hours 10 minutes', 'x'),
    (${agent.id}, 'agent', 'Ask "Ana"', NULL, now() - interval '1 minute', 'agent')`;
  await reconcileMissions();
  expect(await missions(agent.id)).toHaveLength(0);
  expect(await schedules(agent.id)).toHaveLength(2);

  await persistLifecycle(actor, agent.id, 'shadow');
  await Promise.all([reconcileMissions(), reconcileMissions()]);
  const [session] = await missions(agent.id);
  const reminders = await inbox(sql, session.id, 'reminder');
  expect(reminders).toHaveLength(2);
  expect(reminders.find(({ source }) => source === 'administrator')?.body).toContain('comes once');
  const own = reminders.find(({ source }) => source === 'orbit')!.body;
  expect(own).toContain(JSON.stringify('Ask "Ana"'));
  expect(own).not.toContain('It was due at');
  const [left, ...others] = await schedules(agent.id);
  expect(others).toHaveLength(0);
  expect(left.next_at.getTime()).toBeGreaterThan(Date.now());
  expect(left.next_at.getTime()).toBeLessThan(Date.now() + hour);
});

test('a new time zone moves the times of day', async () => {
  const agent = await seed({ config: { timeZone: 'UTC' } });
  await call('create_schedule', {
    agentId: agent.id,
    text: 'Morning',
    repeat: { every: 'day', time: '09:00' },
  });
  await change(agent.id, { timeZone: 'Asia/Tokyo' });
  const [moved] = await schedules(agent.id);
  expect(moved.next_at.toISOString()).toContain('T00:00:00');
});

test('a new time zone keeps a first time that was chosen for later', async () => {
  const agent = await seed({ config: { timeZone: 'UTC' } });
  const at = new Date(Date.now() + 90 * 86_400_000);
  await call('create_schedule', {
    agentId: agent.id,
    text: 'From spring on',
    at: at.toISOString(),
    repeat: { every: 'day', time: '09:00' },
  });
  await change(agent.id, { timeZone: 'Asia/Tokyo' });
  const [kept] = await schedules(agent.id);
  expect(kept.next_at).toEqual(at);
});

test('a stop forgets how often the model refused before', async () => {
  const agent = await seed();
  const id = await mission(agent.id);
  await sql`UPDATE agent_sessions SET failures=6 WHERE id=${id}`;
  await persistLifecycle(actor, agent.id, 'stopped');
  expect((await missions(agent.id))[0].failures).toBe(0);
});

async function action(
  agentId: string,
  values: { type?: string; review?: string; sentAgo?: number; queued?: boolean } = {},
) {
  const type = values.type ?? 'x.post';
  const [intent] = await sql`INSERT INTO action_intents(agent_id, action_type, payload, decision,
      reasons, idempotency_key, review_status, recipients)
    VALUES (${agentId}, ${type}, ${sql.json({ draft: 'A post' })}, 'allow', ${sql.json([])},
      ${randomUUID()}, ${values.review ?? null}, ${sql.json([])}) RETURNING id`;
  if (values.queued || values.sentAgo !== undefined) {
    const at = values.sentAgo === undefined ? null : new Date(Date.now() - values.sentAgo);
    const [job] = await sql`INSERT INTO jobs(type, payload, status, available_at)
      VALUES ('channel.outbound', ${sql.json({ agentId })}, ${at ? 'completed' : 'pending'}, now() + interval '1 day') RETURNING id`;
    await sql`INSERT INTO outbound_actions(agent_id, intent_id, action_type, status, idempotency_key,
        body, job_id, dispatched_at, completed_at)
      VALUES (${agentId}, ${intent.id}, ${type}, ${at ? 'sent' : 'queued'}, ${randomUUID()},
        'A post', ${job.id}, ${at}, ${at})`;
  }
  return intent.id as string;
}

test('quiet hours, posts per day and spacing hold deliveries back', async () => {
  const at = new Date('2027-01-05T22:30:00Z');
  const agent = await seed({
    config: {
      timeZone: 'Europe/Zagreb',
      limits: { responseDelaySeconds: 0, quietHours: { start: '23:00', end: '07:00' } },
    },
  });
  const delay = (type: string, now?: Date) =>
    db().transaction((tx) => limitDelay(tx, agent.id, { type }, undefined, now));
  expect((await delay('email.send', at))?.until).toEqual(new Date('2027-01-06T06:00:00Z'));
  expect(await delay('email.send', new Date('2027-01-05T12:00:00Z'))).toBeUndefined();

  await change(agent.id, {
    timeZone: 'UTC',
    limits: { responseDelaySeconds: 0, postSpacingHours: 6 },
  });
  await action(agent.id, { sentAgo: 2 * hour });
  const spaced = (await delay('x.post'))!.until.getTime();
  expect(Math.abs(spaced - (Date.now() + 4 * hour))).toBeLessThan(60_000);
  expect(await delay('x.reply')).toBeUndefined();

  await change(agent.id, { limits: { responseDelaySeconds: 0, maxPostsPerDay: 1 } });
  await action(agent.id, { sentAgo: 0 });
  expect((await delay('x.post'))?.reason).toContain('tomorrow');
  const refusal = () =>
    db().transaction((tx) => postLimitRefusal(tx, agent.id, { type: 'x.post' }));
  expect(await refusal()).toBeNull();
  await action(agent.id, { review: 'pending' });
  expect(await refusal()).toContain('already waiting');
});

test('the agent sees its actions and withdraws what has not left', async () => {
  const agent = await seed();
  const session = await mission(agent.id);
  const other = await seed();
  const waiting = await action(agent.id, { review: 'pending' });
  const queued = await action(agent.id, { queued: true });
  const sent = await action(agent.id, { sentAgo: hour });
  const foreign = await action(other.id, { review: 'pending' });
  const { results } = await act(
    sql,
    session,
    [['list_my_actions', {}]],
    [waiting, queued, sent, foreign].map((actionId) => ['withdraw_action', { actionId }]),
    [['list_my_actions', { only: 'open' }]],
  );
  const listed = results[0].actions as { actionId: string; status: string }[];
  expect(Object.fromEntries(listed.map(({ actionId, status }) => [actionId, status]))).toEqual({
    [waiting]: 'waiting for approval',
    [queued]: 'queued',
    [sent]: 'sent',
  });
  expect(results.slice(1, 3)).toEqual([{ withdrawn: true }, { withdrawn: true }]);
  expect(results[3].error).toContain('Too late');
  expect(results[4].error).toContain('no action');
  expect(results[5].actions).toEqual([]);

  expect(await reviewProposedAction(actor, agent.id, waiting, 'approved', {})).toHaveProperty(
    'error',
  );
  const [delivery] = await sql`SELECT o.status, j.status AS job FROM outbound_actions o
    JOIN jobs j ON j.id=o.job_id WHERE o.intent_id=${queued}`;
  expect(delivery).toEqual({ status: 'blocked', job: 'cancelled' });
});

test('an action whose earlier delivery attempt may have arrived is not withdrawn', async () => {
  const agent = await seed();
  const queued = await action(agent.id, { type: 'email.send', queued: true });
  await sql`UPDATE jobs SET attempts=1
    WHERE id=(SELECT job_id FROM outbound_actions WHERE intent_id=${queued})`;
  const { results } = await act(sql, await mission(agent.id), [
    ['withdraw_action', { actionId: queued }],
  ]);
  expect(results[0].error).toContain('Too late');
});

test('of an approval and a withdrawal at the same moment only one takes effect', async () => {
  const agent = await seed({ lifecycle: 'live', tools: ['x.post'], approvals: ['x.post'] });
  const session = await mission(agent.id);
  for (let round = 0; round < 4; round += 1) {
    const intent = await action(agent.id, { review: 'pending' });
    const [reviewed, { results }] = await Promise.all([
      reviewProposedAction(actor, agent.id, intent, 'rejected', {}),
      act(sql, session, [['withdraw_action', { actionId: intent }]]),
    ]);
    expect('message' in reviewed).not.toBe('withdrawn' in results[0]);
  }
});

test('guidance and limits reach the agent as its administrator’s', async () => {
  const agent = await seed({
    tools: ['x.post'],
    config: {
      timeZone: 'Europe/Zagreb',
      limits: { responseDelaySeconds: 60, maxPostsPerDay: 2 },
      routines: {
        'x.publication': {
          publishingInstructions: 'One lesson per post',
          editorialPolicy: {
            topics: 'Audit trails',
            formatMix: 'Mostly text',
            weeklyMinimum: 2,
            weeklyMaximum: 4,
          },
        },
      },
    },
  });
  const { requests } = await act(sql, await mission(agent.id));
  const system = JSON.stringify(requests[0].messages[0]);
  for (const text of ['One lesson per post', 'Audit trails', 'Mostly text', '2', '4'])
    expect(system).toContain(text);
});
