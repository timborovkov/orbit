import { afterAll, beforeAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import postgres from 'postgres';

import { listMigrationFiles, migrateDatabase } from '../scripts/migrate';

const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is required');

const name = `orbit_cutover_${randomUUID().replaceAll('-', '')}`;
const server = postgres(url, { max: 1 });
const databaseUrl = new URL(url);
databaseUrl.pathname = `/${name}`;
let sql: ReturnType<typeof postgres>;

const agent = randomUUID();
const versions = [randomUUID(), randomUUID()];
const earlierCase = randomUUID();
const decision = (answer: string, configChanges: unknown[] = []) => ({
  steps: [
    { stage: 'evaluator', decision: { answer: null } },
    { stage: 'main', decision: { answer, configChanges } },
  ],
  actions: [],
  error: null,
});

beforeAll(async () => {
  await server`CREATE DATABASE ${server(name)}`;
  const before = await mkdtemp(join(tmpdir(), 'orbit-migrations-'));
  const drizzle = new URL('../apps/web/drizzle/', import.meta.url);
  for (const file of await listMigrationFiles(drizzle))
    if (file < '0070') await cp(new URL(file, drizzle), join(before, file));
  await migrateDatabase({
    databaseUrl: databaseUrl.href,
    migrationsDir: pathToFileURL(`${before}/`),
  });
  await rm(before, { recursive: true });
  sql = postgres(databaseUrl.href, { max: 1 });
  await sql`INSERT INTO agents(id, name, mission, lifecycle) VALUES (${agent}, 'Sarah', 'Sell', 'paused')`;
  for (const [index, id] of versions.entries())
    await sql`INSERT INTO agent_configurations(id, agent_id, version, config, actor)
      VALUES (${id}, ${agent}, ${index + 1}, '{}', 'test')`;
  const turn = async (
    minute: number,
    values: { actor: string; status: string; input: string; result: object; version?: number },
  ) =>
    await sql`INSERT INTO simulation_runs(agent_id, configuration_id, origin, input, actor, status, result, created_at, expires_at)
      VALUES (${agent}, ${versions[values.version ?? 0]}, 'admin_chat', ${values.input}, ${values.actor}, ${values.status},
        ${sql.json(values.result as never)}, ${`2026-01-01T00:0${minute}:00Z`}, now())`;
  await turn(1, {
    actor: 'ada@example.com',
    status: 'completed',
    input: 'Be shorter?',
    result: {
      ...decision('Try this.', [{ field: 'instructions', value: 'Be brief.' }]),
      configReview: { status: 'applied', version: 2 },
    },
  });
  await turn(2, {
    actor: 'ada@example.com',
    status: 'failed',
    input: 'Hello?',
    result: { steps: [], actions: [], error: 'No answer.' },
  });
  await turn(3, {
    actor: 'ada@example.com',
    status: 'completed',
    input: 'Now warmer.',
    version: 1,
    result: decision('How about this?', [{ field: 'personality', value: 'Warm.' }]),
  });
  await turn(4, {
    actor: 'bob@example.com',
    status: 'queued',
    input: 'Mine alone',
    result: { steps: [], actions: [], error: null },
  });
  await sql`INSERT INTO evaluation_cases(id, agent_id, title, source_kind, input, recipients, actor)
    VALUES (${earlierCase}, ${agent}, 'Pricing', 'playground', 'What does it cost?', '["ada"]', 'test')`;
  await sql`INSERT INTO evaluation_comparisons(agent_id, case_id, left_configuration_id, right_configuration_id, status, actor)
    VALUES (${agent}, ${earlierCase}, ${versions[0]!}, ${versions[1]!}, 'running', 'test')`;
  await migrateDatabase({ databaseUrl: databaseUrl.href });
}, 60_000);

afterAll(async () => {
  await sql?.end();
  await server`DROP DATABASE IF EXISTS ${server(name)}`;
  await server.end();
});

test('each administrator keeps their earlier chat, in order, with what was decided', async () => {
  const chats = await sql`SELECT * FROM agent_sessions ORDER BY actor`;
  expect(chats.map(({ actor, kind, status, next_seq }) => [actor, kind, status, next_seq])).toEqual(
    [
      ['ada@example.com', 'admin_chat', 'ended', 7],
      ['bob@example.com', 'admin_chat', 'ended', 3],
    ],
  );
  const said = await sql`SELECT body, delivered_seq FROM session_inbox
    WHERE session_id = ${chats[0]!.id} ORDER BY delivered_seq`;
  expect(said.map((row) => [row.body, row.delivered_seq])).toEqual([
    ['Be shorter?', 1],
    ['Hello?', 3],
    ['Now warmer.', 5],
  ]);
  const answers = await sql`SELECT seq, message->'content'->0->>'text' AS text, configuration_id
    FROM session_entries WHERE session_id = ${chats[0]!.id} AND kind = 'assistant' ORDER BY seq`;
  expect(answers.map((row) => [row.seq, row.text, row.configuration_id])).toEqual([
    [2, 'Try this.', versions[0]],
    [6, 'How about this?', versions[1]],
  ]);
  const proposals = await sql`SELECT seq, changes, review, base_configuration_id
    FROM configuration_proposals ORDER BY seq`;
  expect(proposals.map((row) => ({ ...row }))).toEqual([
    {
      seq: 2,
      changes: [{ field: 'instructions', value: 'Be brief.' }],
      review: { status: 'applied', version: 2 },
      base_configuration_id: versions[0],
    },
    {
      seq: 6,
      changes: [{ field: 'personality', value: 'Warm.' }],
      review: null,
      base_configuration_id: versions[1],
    },
  ] as never);
});

test('nothing starts, and unfinished work says why it stopped', async () => {
  expect(await sql`SELECT id FROM jobs WHERE status IN ('pending', 'claimed')`).toHaveLength(0);
  const [{ lifecycle }] = await sql`SELECT lifecycle FROM agents WHERE id = ${agent}`;
  expect(lifecycle).toBe('paused');
  const [waiting] = await sql`SELECT status FROM simulation_runs WHERE input = 'Mine alone'`;
  expect(waiting!.status).toBe('interrupted');
  const [comparison] = await sql`SELECT status, error FROM evaluation_comparisons`;
  expect(comparison).toMatchObject({
    status: 'failed',
    error: expect.stringContaining('Start it again'),
  });
});

test('a saved case becomes the event the agent received', async () => {
  const [row] = await sql`SELECT events FROM evaluation_cases WHERE id = ${earlierCase}`;
  expect(row!.events).toEqual([
    { source: 'external', type: 'playground.event', body: 'With: ada\n\nWhat does it cost?' },
  ]);
});
