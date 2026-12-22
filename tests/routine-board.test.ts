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
const { changePlannedPost, checkRoutineNow } = await import('@/lib/server/routine-schedule');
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
          enabled: true,
          mode: 'approval',
          intervalHours: 24,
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

async function addJob(type: string, at: Date, payload = {}) {
  const [job] = await sql`INSERT INTO jobs(type,payload,status,available_at)
    VALUES(${type},${sql.json({ agentId, ...payload })},'pending',${at}) RETURNING id`;
  return job!.id as string;
}

async function jobTime(id: string) {
  const [job] = await sql`SELECT available_at, status FROM jobs WHERE id=${id}`;
  return { at: (job!.available_at as Date).getTime(), status: job!.status as string };
}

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

test('a planned post can be moved and skipped, but not into the past or quiet hours', async () => {
  const noon = new Date(Date.now() + 48 * hour);
  noon.setUTCHours(12, 0, 0, 0);
  const id = await addJob('x.publication.opportunity', noon);
  const { planned } = await getRoutineBoard(agentId, new Date());
  expect(planned).toEqual([
    { jobId: id, routineId: 'x.publication', at: noon, running: false, oneOff: false },
  ]);
  expect(await getComingUp()).toContainEqual(
    expect.objectContaining({ id, agentId, text: 'Writes a post', practising: false }),
  );

  expect(await changePlannedPost(actor, agentId, id, { move: new Date(0) })).toHaveProperty(
    'error',
  );
  const quiet = new Date(noon);
  quiet.setUTCHours(1, 30);
  expect(await changePlannedPost(actor, agentId, id, { move: quiet })).toHaveProperty('error');
  expect((await jobTime(id)).at).toBe(noon.getTime());

  const later = new Date(noon.getTime() + hour);
  expect(await changePlannedPost(actor, agentId, id, { move: later })).toEqual({
    message: 'Moved.',
  });
  expect((await jobTime(id)).at).toBe(later.getTime());
  await changePlannedPost(actor, agentId, id, { skip: true });
  expect(await jobTime(id)).toEqual({ at: later.getTime() + 24 * hour, status: 'pending' });

  // Skipping into quiet hours goes on to the next free time instead of failing.
  await sql`UPDATE agent_configurations
    SET config=jsonb_set(config,'{routines,x.publication,intervalHours}','8') WHERE id=${configurationId}`;
  const evening = new Date(noon);
  evening.setUTCHours(17, 30);
  await changePlannedPost(actor, agentId, id, { move: evening });
  expect(await changePlannedPost(actor, agentId, id, { skip: true })).toHaveProperty('message');
  expect((await jobTime(id)).at).toBe(evening.getTime() + 16 * hour);

  // A single post has no rhythm to go on with.
  const single = await addJob('x.publication.opportunity', noon, { oneOff: true });
  await changePlannedPost(actor, agentId, single, { skip: true });
  expect((await jobTime(single)).status).toBe('cancelled');
  // Another agent's page cannot reach this plan.
  expect(await changePlannedPost(actor, randomUUID(), id, { skip: true })).toHaveProperty('error');
  const [{ count }] = await sql`SELECT count(*)::int AS count FROM audit WHERE actor=${actor}`;
  expect(count).toBe(5);
});

test('checking now brings only the asked routine forward, and not while paused', async () => {
  const later = new Date(Date.now() + hour);
  const mentions = await addJob('x.mentions.poll', later);
  const messages = await addJob('x_dm.poll', later);
  expect(await checkRoutineNow(actor, agentId, 'x.public-replies')).toEqual({
    message: 'Checking now.',
  });
  expect((await jobTime(mentions)).at).toBeLessThanOrEqual(Date.now());
  expect((await jobTime(messages)).at).toBe(later.getTime());
  // The agent searches by itself, so there is no check to bring forward.
  expect(await checkRoutineNow(actor, agentId, 'x.discovery')).toHaveProperty('error');
  await sql`DELETE FROM jobs WHERE id IN ${sql([mentions, messages])}`;
  expect(await checkRoutineNow(actor, agentId, 'x_dm.inbox')).toHaveProperty('error');

  const following = await addJob('x.following.sync', later);
  await checkRoutineNow(actor, agentId, 'x.following');
  expect((await jobTime(following)).at).toBeLessThanOrEqual(Date.now());

  const waiting = await addJob('x.mentions.poll', later);
  await sql`UPDATE agents SET lifecycle='paused' WHERE id=${agentId}`;
  expect(await checkRoutineNow(actor, agentId, 'x.public-replies')).toHaveProperty('error');
  expect((await jobTime(waiting)).at).toBe(later.getTime());
});
