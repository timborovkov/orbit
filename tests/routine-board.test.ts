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
const { getAgentDirectory } = await import('@/lib/server/workspace-queries');
const { getApprovalsInbox, listAgentReviews } = await import('@/lib/server/approval-queries');
const { getAgentUsage } = await import('@/lib/server/agent-queries');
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

test('what a try or an evaluation would have done is not the agent’s week', async () => {
  const counts = async () => {
    const { weeks } = await getRoutineBoard(agentId, new Date());
    return ['x.publication', 'x.public-replies'].map((id) => {
      const week = weeks.get(id);
      return [week?.found, week?.chosen];
    });
  };
  const post = randomUUID();
  await sql`INSERT INTO source_events(agent_id,provider,provider_event_id,payload,text,author_username,ingested_at)
    VALUES(${agentId},'x',${post},'{"kind":"mention"}','Tried out on','visitor',now())`;
  const before = await counts();
  const [session] =
    await sql`INSERT INTO agent_sessions(agent_id,configuration_id,kind,simulated,status,objective,actor)
    VALUES(${agentId},${configurationId},'playground',true,'sleeping','Fixture',${actor}) RETURNING id`;
  for (const [type, payload] of [
    ['x.post', { draft: 'A test post.' }],
    ['x.reply', { postId: post, draft: 'A test answer.' }],
  ] as const)
    await sql`INSERT INTO action_intents(agent_id,session_id,action_type,payload,recipients,idempotency_key,decision)
      VALUES(${agentId},${session!.id},${type},${sql.json(payload)},'[]',${randomUUID()},'suppressed')`;
  expect(await counts()).toEqual(before);
});

test('an approval shows the post it answers and the log entry it came from', async () => {
  const other = randomUUID();
  await sql`INSERT INTO agents(id,name,mission,lifecycle,budgets)
    VALUES(${other},'Approval fixture','Fixture','live',${sql.json(budgetDefaults)})`;
  try {
    const [configuration] =
      await sql`INSERT INTO agent_configurations(agent_id,version,config,actor)
      SELECT ${other},1,config,${actor} FROM templates WHERE id='sales' RETURNING id`;
    const session = async (kind: string, parent?: string, call?: string) => {
      const [row] =
        await sql`INSERT INTO agent_sessions(agent_id,configuration_id,kind,simulated,status,objective,actor,parent_id,parent_call)
        VALUES(${other},${configuration!.id},${kind},false,'sleeping','Fixture',${actor},${parent ?? null},${call ?? null}) RETURNING id`;
      return row!.id as string;
    };
    const mission = await session('mission');
    const task = await session('child', mission, `session:${mission}:4:0`);
    const chat = await session('admin_chat');
    // The same post can be stored once for each account that received it.
    for (const account of ['1', '2'])
      await sql`INSERT INTO source_events(agent_id,provider,account_id,provider_event_id,payload,text,author_username)
        VALUES(${other},'x',${account},'900','{"kind":"mention"}','How much is it?','asker')`;
    const propose = (sessionId: string, seq: number) =>
      sql`INSERT INTO action_intents(agent_id,session_id,call_key,action_type,payload,recipients,idempotency_key,decision,review_status)
        VALUES(${other},${sessionId},${`session:${sessionId}:${seq}:0`},'x.reply',
          ${sql.json({ postId: '900', draft: `From ${sessionId}` })},'[]',${randomUUID()},'needs-approval','pending')`;
    await propose(mission, 12);
    await propose(task, 2);
    await propose(chat, 7);

    const { items } = await getApprovalsInbox(other);
    expect(items).toHaveLength(3);
    const entry = (id: string) => items.find(({ draft }) => draft === `From ${id}`)?.logEntry;
    expect([entry(mission), entry(task), entry(chat)]).toEqual([12, 4, null]);
    for (const { sourcePost } of items)
      expect(sourcePost).toMatchObject({ author: '@asker', text: 'How much is it?' });
    expect((await listAgentReviews(other)).at(0)?.sourcePost?.author).toBe('@asker');

    const listed = async () => (await getAgentDirectory()).team.find(({ id }) => id === other);
    expect(await listed()).toMatchObject({ problem: null, work: { status: 'sleeping' } });
    await sql`INSERT INTO session_entries(session_id,seq,kind,message)
      VALUES(${mission},12,'assistant','{"role":"assistant","content":"Done."}')`;
    await sql`UPDATE agent_sessions SET last_error='The model did not answer.', status='awake' WHERE id=${mission}`;
    expect(await listed()).toMatchObject({
      problem: 'The model did not answer.',
      work: { status: 'awake' },
    });
    expect((await getAgentUsage(other)).usage.activeRuns).toBe(1);
  } finally {
    await sql`DELETE FROM action_intents WHERE agent_id=${other}`;
    await sql`DELETE FROM source_events WHERE agent_id=${other}`;
    await sql`DELETE FROM agent_sessions WHERE agent_id=${other}`;
    await sql`DELETE FROM agent_configurations WHERE agent_id=${other}`;
    await sql`DELETE FROM agents WHERE id=${other}`;
  }
});

test('what is written and waits for its time comes up on the agent and on Home', async () => {
  const at = new Date(Date.now() + 60_000);
  const [job] = await sql`INSERT INTO jobs(type,payload,available_at)
    VALUES('fixture.send',${sql.json({ agentId })},${at}) RETURNING id`;
  const [intent] =
    await sql`INSERT INTO action_intents(agent_id,action_type,payload,recipients,idempotency_key,decision)
    VALUES(${agentId},'x.follow','{"username":"builder"}','[]',${randomUUID()},'allow') RETURNING id`;
  const [send] =
    await sql`INSERT INTO outbound_actions(agent_id,intent_id,action_type,status,idempotency_key,body,job_id)
    VALUES(${agentId},${intent!.id},'x.follow','queued',${randomUUID()},'',${job!.id}) RETURNING id`;
  const expected = { id: send!.id, at, text: 'Follows @builder' };
  const [controls] = await sql`SELECT paused FROM controls WHERE id=1`;
  try {
    await sql`UPDATE controls SET paused=false WHERE id=1`;
    expect((await getRoutineBoard(agentId, new Date())).delayed).toMatchObject([expected]);
    expect(await getComingUp()).toContainEqual(expect.objectContaining(expected));
    // The worker looks again every minute, but nothing goes out while sending is paused.
    await sql`UPDATE controls SET paused=true WHERE id=1`;
    expect((await getRoutineBoard(agentId, new Date())).delayed).toEqual([]);
    expect(await getComingUp()).not.toContainEqual(expect.objectContaining({ id: send!.id }));
  } finally {
    await sql`UPDATE controls SET paused=${controls!.paused} WHERE id=1`;
  }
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
