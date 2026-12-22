import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

mock.module('@/lib/auth', () => ({ requireAdmin: async () => 'admin@example.test' }));

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
process.env.DATABASE_URL = databaseUrl;
const sql = postgres(databaseUrl);
const { getComingUp, getRoutineBoard } = await import('@/lib/server/routine-board');
const { moveSchedule, persistSchedule } = await import('@/lib/server/mission');
const { budgetDefaults } = await import('@/lib/budgets');

const actor = 'routine-board@example.test';
const agentId = randomUUID();
const hour = 3600_000;
let configurationId = '';

beforeAll(async () => {
  const [template] = await sql`SELECT config FROM templates WHERE id='sales'`;
  await sql`INSERT INTO agents(id,name,mission,lifecycle,budgets)
    VALUES(${agentId},'Board fixture','Fixture','live',${sql.json(budgetDefaults)})`;
  const [configuration] =
    await sql`INSERT INTO agent_configurations(agent_id,version,config,actor) VALUES(${agentId},1,
    ${sql.json({
      ...template!.config,
      routines: {
        'x.publication': {
          editorialPolicy: {
            timezone: 'UTC',
            topics: '',
            formatMix: '',
            weeklyMinimum: 3,
            weeklyMaximum: 5,
            dailyLimit: 2,
            spacingHours: 0,
            quiet: { start: '01:00', end: '02:00' },
          },
        },
      },
    })},${actor}) RETURNING id`;
  configurationId = configuration!.id;
  await sql`INSERT INTO x_reply_credentials(agent_id,user_id,username,encrypted_token)
    VALUES(${agentId},'770011','board_fixture','unusable')`;
});

afterAll(async () => {
  for (const table of [
    'source_events',
    'policy_decisions',
    'outbound_actions',
    'action_intents',
    'simulation_runs',
    'x_reply_credentials',
    'agent_configurations',
  ])
    await sql`DELETE FROM ${sql(table)} WHERE agent_id=${agentId}`;
  await sql`DELETE FROM jobs WHERE payload->>'agentId'=${agentId}`;
  await sql`DELETE FROM agents WHERE id=${agentId}`;
  await sql`DELETE FROM audit WHERE actor=${actor}`;
  await sql.end();
});

async function received(
  text: string,
  {
    kind,
    refused,
    reason = '',
    draft,
    review,
    status = 'completed',
    ago = hour,
  }: {
    kind?: string;
    refused?: string;
    reason?: string;
    draft?: string;
    review?: 'pending' | 'rejected';
    status?: string;
    ago?: number;
  },
) {
  const run = refused ? null : randomUUID();
  const at = new Date(Date.now() - ago);
  if (run)
    await sql`INSERT INTO simulation_runs(id,agent_id,configuration_id,actor,origin,channel,input,status,expires_at,created_at,result)
      VALUES(${run},${agentId},${configurationId},${actor},'discovery','x',${text},${status},${at},${at},
        ${sql.json({ error: null, actions: [], steps: [{ decision: { reason } }] })})`;
  await sql`INSERT INTO source_events(agent_id,provider,provider_event_id,payload,text,author_username,ingested_at,run_id,admission_status,admission_reason)
    VALUES(${agentId},'x',${randomUUID()},${sql.json(kind ? { kind } : {})},${text},'someone',${at},${run},
      ${refused ? 'rejected' : null},${refused ?? null})`;
  if (run && draft)
    await sql`INSERT INTO action_intents(agent_id,run_id,action_type,payload,recipients,idempotency_key,decision,review_status)
      VALUES(${agentId},${run},'x.reply',${sql.json({ draft })},'[]',${randomUUID()},'needs-approval',${review ?? 'pending'})`;
}

test('a week shows what came in, what was left out and what was decided', async () => {
  await received('Asks for a tool', { reason: 'A real question.', draft: 'We can help.' });
  await received('Turned down', { reason: 'Close enough.', draft: 'Hello.', review: 'rejected' });
  await received('A joke', { reason: 'Nothing to add.' });
  await received('Broken', { status: 'failed' });
  await received('Old post', { refused: 'Older than 2 hours.' });
  await received('Before this week', { ago: 8 * 24 * hour });
  await received('@board_fixture hello', { kind: 'mention' });
  await received('Read in the timeline', { kind: 'feed-post' });

  const { weeks } = await getRoutineBoard(agentId, new Date());
  const search = weeks.get('x.discovery')!;
  expect(search).toMatchObject({ found: 5, read: 4, chosen: 2, sent: 0, filtered: 1 });
  const outcomes = Object.fromEntries(search.recent.map((item) => [item.text, item]));
  expect(outcomes['Asks for a tool']).toMatchObject({
    outcome: 'review',
    author: '@someone',
    draft: 'We can help.',
    reason: 'A real question.',
  });
  expect(outcomes['Turned down']?.outcome).toBe('rejected');
  expect(outcomes['A joke']?.outcome).toBe('skipped');
  expect(outcomes['Broken']?.outcome).toBe('failed');
  expect(outcomes['Old post']).toMatchObject({ outcome: 'skipped', reason: 'Older than 2 hours.' });
  expect(weeks.get('x.public-replies')).toMatchObject({ found: 1, read: 1 });
});

test('what the mission read and decided counts for the routine it belongs to', async () => {
  const [mission] =
    await sql`INSERT INTO agent_sessions(agent_id,configuration_id,kind,simulated,status,objective,actor)
    VALUES(${agentId},${configurationId},'mission',false,'sleeping','Fixture',${actor}) RETURNING id`;
  const sessionId = mission!.id as string;
  const arrive = async (text: string, kind: string, read: boolean, queries?: string[]) => {
    const post = randomUUID();
    await sql`INSERT INTO source_events(agent_id,provider,provider_event_id,payload,text,author_username,ingested_at)
      VALUES(${agentId},'x',${post},${sql.json({ kind, ...(queries && { discoveryQueries: queries }) })},${text},'visitor',now())`;
    if (kind !== 'feed-post')
      await sql`INSERT INTO session_inbox(session_id,key,source,type,body,delivered_seq)
        VALUES(${sessionId},${`x:${post}`},'external','mention',${text},${read ? 1 : null})`;
    return post;
  };
  const propose = (type: string, payload: Record<string, string>) =>
    sql`INSERT INTO action_intents(agent_id,session_id,action_type,payload,recipients,idempotency_key,decision,review_status)
      VALUES(${agentId},${sessionId},${type},${sql.json(payload)},'[]',${randomUUID()},'needs-approval','pending')`;
  const before = (await getRoutineBoard(agentId, new Date())).weeks;
  await arrive('Read and left', 'mention', true);
  await arrive('Not read yet', 'mention', false);
  const question = await arrive('A question', 'mention', true);
  await propose('x.reply', { postId: question, draft: 'An answer.', reason: 'They asked us.' });
  await arrive('Searched for', 'feed-post', true, ['audit trail']);
  await propose('x.post', { draft: 'Our own post.', reason: 'News.' });

  const { weeks } = await getRoutineBoard(agentId, new Date());
  const replies = weeks.get('x.public-replies')!;
  const old = before.get('x.public-replies')!;
  expect([replies.found - old.found, replies.read - old.read, replies.chosen - old.chosen]).toEqual(
    [3, 2, 1],
  );
  const outcomes = Object.fromEntries(replies.recent.map((item) => [item.text, item]));
  expect(outcomes['A question']).toMatchObject({
    outcome: 'review',
    draft: 'An answer.',
    reason: 'They asked us.',
  });
  expect(outcomes['Read and left']?.outcome).toBe('skipped');
  expect(outcomes['Not read yet']?.outcome).toBe('waiting');
  expect(weeks.get('x.discovery')!.found).toBe(before.get('x.discovery')!.found + 1);
  expect(weeks.get('x.publication')).toMatchObject({ found: 1, chosen: 1 });
  expect(weeks.get('x.publication')!.recent[0]).toMatchObject({
    outcome: 'review',
    draft: 'Our own post.',
  });
});

test('a busy week still loads', async () => {
  const busy = randomUUID();
  await sql`INSERT INTO agents(id,name,mission,lifecycle,budgets)
    VALUES(${busy},'Busy','Fixture','live',${sql.json(budgetDefaults)})`;
  try {
    const [version] = await sql`INSERT INTO agent_configurations(agent_id,version,config,actor)
      SELECT ${busy},1,config,${actor} FROM agent_configurations WHERE id=${configurationId} RETURNING id`;
    const [mission] =
      await sql`INSERT INTO agent_sessions(agent_id,configuration_id,kind,simulated,status,objective,actor)
      VALUES(${busy},${version!.id},'mission',false,'sleeping','Fixture',${actor}) RETURNING id`;
    await sql`INSERT INTO source_events(agent_id,provider,provider_event_id,payload,text,ingested_at)
      SELECT ${busy},'x',${busy} || ':' || n,'{"kind":"mention"}','Hello',now() FROM generate_series(1,5000) n`;
    await sql`INSERT INTO action_intents(agent_id,session_id,action_type,payload,recipients,idempotency_key,decision,review_status)
      SELECT ${busy},${mission!.id},'x.reply',jsonb_build_object('postId',${busy} || ':' || n,'draft','Hi.'),
        '[]',${busy} || ':' || n,'needs-approval','pending' FROM generate_series(1,4000) n`;
    await sql`ANALYZE source_events, action_intents`;
    const started = performance.now();
    const { weeks } = await getRoutineBoard(busy, new Date());
    expect(weeks.get('x.public-replies')).toMatchObject({ found: 5000, chosen: 4000 });
    // Comparing every post with every action took more than ten seconds.
    expect(performance.now() - started).toBeLessThan(5000);
  } finally {
    for (const table of [
      'source_events',
      'action_intents',
      'agent_sessions',
      'agent_configurations',
    ])
      await sql`DELETE FROM ${sql(table)} WHERE agent_id=${busy}`;
    await sql`DELETE FROM agents WHERE id=${busy}`;
  }
}, 60_000);

test('a reminder can be moved and skipped, and comes up on Home', async () => {
  const noon = new Date(Date.now() + 48 * hour);
  noon.setUTCHours(12, 0, 0, 0);
  const daily = await persistSchedule(actor, agentId, {
    text: 'Write a post.',
    cadence: { every: 'day', time: '12:00' },
    at: noon,
    routineId: 'x.publication',
  });
  if ('error' in daily) throw new Error(daily.error);
  const { id } = daily.schedule;
  const next = async () =>
    (await getRoutineBoard(agentId, new Date())).schedules.find((row) => row.id === id)?.nextAt;
  expect((await getRoutineBoard(agentId, new Date())).schedules).toMatchObject([
    { id, routineId: 'x.publication', nextAt: noon },
  ]);
  const upcoming = () => getComingUp().then((items) => items.find((item) => item.id === id));
  expect(await upcoming()).toMatchObject({ agentId, text: 'Write a post.', practising: false });

  expect(await moveSchedule(actor, agentId, id, new Date(0))).toHaveProperty('error');
  expect(await next()).toEqual(noon);
  const later = new Date(noon.getTime() + hour);
  expect(await moveSchedule(actor, agentId, id, later)).toEqual({ message: 'Moved.' });
  expect(await next()).toEqual(later);
  // The rhythm stays as it was, so the time after the moved one is the regular one.
  await moveSchedule(actor, agentId, id, 'skip');
  expect(await next()).toEqual(new Date(noon.getTime() + 24 * hour));
  // Another agent's page cannot reach it.
  expect(await moveSchedule(actor, randomUUID(), id, 'skip')).toHaveProperty('error');

  // A single reminder has no rhythm to go on with.
  const once = await persistSchedule(actor, agentId, { text: 'Once.', cadence: null, at: noon });
  if ('error' in once) throw new Error(once.error);
  await moveSchedule(actor, agentId, once.schedule.id, 'skip');
  expect((await getRoutineBoard(agentId, new Date())).schedules).toHaveLength(1);

  await sql`UPDATE agents SET lifecycle='paused' WHERE id=${agentId}`;
  expect(await upcoming()).toBeUndefined();
});
