import { afterAll, beforeAll, expect, test } from 'bun:test';

import { refreshStaleCollation } from '@orbit/migrate';
import postgres from 'postgres';

// Real PostgreSQL. A scratch database stands in for one whose image moved to a newer collation
// library (ICU here, since the C.UTF-8 libc locale reports no version):
// its recorded collation version is set to an old one, which needs a superuser.
const databaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgres://orbit:orbit_dev@127.0.0.1:5432/orbit_test';
if (!new URL(databaseUrl).pathname.endsWith('/orbit_test')) throw new Error('Use orbit_test.');
const scratch = 'orbit_collation_test';
const scratchUrl = (() => {
  const url = new URL(databaseUrl);
  url.pathname = `/${scratch}`;
  return url.toString();
})();
const admin = postgres(databaseUrl, { max: 1, onnotice: () => {} });

beforeAll(async () => {
  await admin.unsafe(`DROP DATABASE IF EXISTS ${scratch}`);
  await admin.unsafe(
    `CREATE DATABASE ${scratch} TEMPLATE template0 LOCALE_PROVIDER icu ICU_LOCALE 'und' LOCALE 'C.UTF-8'`,
  );
  const db = postgres(scratchUrl, { max: 1, onnotice: () => {} });
  await db`CREATE TABLE people (name text PRIMARY KEY)`;
  await db`INSERT INTO people VALUES ('Ana'), ('bob'), ('Émile')`;
  await db.end();
});

afterAll(async () => {
  await admin.unsafe(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`);
  await admin.end();
});

const versions = async () => {
  const [row] = await admin`SELECT datcollversion AS recorded,
    pg_database_collation_actual_version(oid) AS actual FROM pg_database WHERE datname = ${scratch}`;
  return row as { recorded: string | null; actual: string | null };
};

test('a stale collation version is repaired once, without leaving invalid indexes', async () => {
  const { actual } = await versions();
  expect(actual).toBeTruthy();
  await admin`UPDATE pg_database SET datcollversion = '2.36' WHERE datname = ${scratch}`;
  const logs: string[] = [];
  const log = (message: string) => logs.push(message);

  expect(await refreshStaleCollation({ databaseUrl: scratchUrl, log })).toBe('refreshed');
  expect(await versions()).toEqual({ recorded: actual, actual });
  expect(logs[0]).toContain(`from 2.36 to ${actual}`);

  const db = postgres(scratchUrl, { max: 1, onnotice: () => {} });
  try {
    expect(await db`SELECT 1 FROM pg_index WHERE NOT indisvalid`).toHaveLength(0);
    expect((await db`SELECT name FROM people WHERE name = 'Émile'`).length).toBe(1);
  } finally {
    await db.end();
  }

  // Every later deploy only checks.
  logs.length = 0;
  expect(await refreshStaleCollation({ databaseUrl: scratchUrl, log })).toBe('current');
  expect(logs).toEqual([]);
}, 60_000);
