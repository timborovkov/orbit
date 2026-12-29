import { afterAll, beforeAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import postgres from 'postgres';

import { migrateDatabase } from '../scripts/migrate';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
const name = `orbit_search_${randomUUID().slice(0, 8)}`;
const target = new URL(databaseUrl);
target.pathname = `/${name}`;
const admin = postgres(databaseUrl);
const sql = postgres(target.href);
const migrations = path.resolve(import.meta.dir, '../apps/web/drizzle');
let earlier = '';

beforeAll(async () => {
  await admin.unsafe(`CREATE DATABASE ${name}`);
  earlier = await mkdtemp(path.join(tmpdir(), 'orbit-migrations-'));
  for (const file of await readdir(migrations))
    if (file < '0079') await cp(path.join(migrations, file), path.join(earlier, file));
  await migrateDatabase({ sql, migrationsDir: pathToFileURL(earlier + '/') });
});
afterAll(async () => {
  await sql.end();
  await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.end();
  await rm(earlier, { recursive: true, force: true });
});

test('the Treg web search becomes the one web search, except where a template left it out', async () => {
  const both = ['treg.web.search', 'web.search'];
  await sql`INSERT INTO agents(name, mission, enabled_tools) VALUES
    ('had it', 'Fixture', '["x.post","treg.web.search"]'), ('had neither', 'Fixture', '["x.post"]')`;
  await sql`UPDATE controls SET tool_defaults = ${sql.json({ grant: ['treg.web.search'], remove: [] })}`;
  for (const [id, defaults] of Object.entries({
    support: { grant: [], remove: ['treg.web.search'] },
    sales: { grant: ['web.search'], remove: ['treg.web.search'] },
    community: { grant: ['treg.web.search'], remove: ['web.search'] },
    recruitment: { grant: [], remove: both },
  }))
    await sql`UPDATE templates SET tool_defaults = ${sql.json(defaults)} WHERE id = ${id}`;

  await migrateDatabase({ sql });

  const agents = await sql`SELECT name, enabled_tools FROM agents ORDER BY name`;
  expect(agents.map((agent) => agent.enabled_tools)).toEqual([
    ['x.post', 'web.search'],
    ['x.post'],
  ]);
  const [{ tool_defaults: workspace }] = await sql`SELECT tool_defaults FROM controls`;
  expect(workspace).toEqual({ grant: ['web.search'], remove: [] });
  const templates = await sql`SELECT id, tool_defaults FROM templates`;
  const defaults = Object.fromEntries(templates.map((row) => [row.id, row.tool_defaults]));
  expect(defaults).toMatchObject({
    support: { grant: [], remove: ['web.search'] },
    sales: { grant: ['web.search'], remove: [] },
    community: { grant: [], remove: ['web.search'] },
    recruitment: { grant: [], remove: ['web.search'] },
  });
});
