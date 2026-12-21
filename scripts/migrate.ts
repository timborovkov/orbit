import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import postgres from 'postgres';

/** Postgres advisory lock key shared by pre-deploy and startup migrators. */
export const ORBIT_MIGRATION_LOCK_KEY = 712604;

const defaultMigrationsDir = new URL('../apps/web/drizzle/', import.meta.url);

export type MigrationSql = ReturnType<typeof postgres>;

export type MigrateDatabaseOptions = {
  databaseUrl?: string;
  migrationsDir?: URL;
  /** Inject a client in tests; when set, the caller owns `end()`. */
  sql?: MigrationSql;
};

export async function listMigrationFiles(
  migrationsDir: URL = defaultMigrationsDir,
): Promise<string[]> {
  return (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
}

export async function migrateDatabase(options: MigrateDatabaseOptions = {}): Promise<void> {
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required for migrations');

  const migrationsDir = options.migrationsDir ?? defaultMigrationsDir;
  const owned = !options.sql;
  const sql = options.sql ?? postgres(databaseUrl, { max: 1, onnotice: () => {} });

  try {
    await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(${ORBIT_MIGRATION_LOCK_KEY})`;
      await tx`CREATE TABLE IF NOT EXISTS orbit_migrations (name text PRIMARY KEY)`;
      const files = await listMigrationFiles(migrationsDir);
      for (const name of files) {
        if ((await tx`SELECT name FROM orbit_migrations WHERE name=${name}`).length) continue;
        await tx.unsafe(await readFile(new URL(name, migrationsDir), 'utf8'));
        await tx`INSERT INTO orbit_migrations VALUES (${name})`;
      }
    });
  } finally {
    if (owned) await sql.end();
  }
}

/** Separate from migrations: the reindex runs outside a transaction and can take minutes. */
const ORBIT_COLLATION_LOCK_KEY = 712605;

type CollationOutcome = 'current' | 'refreshed' | 'failed' | 'unsupported';

/**
 * A new PostgreSQL image can ship a newer C library whose text sort order differs from the one
 * the database's indexes were built with. PostgreSQL then warns of a collation version mismatch on
 * every connection, and text indexes may hold rows in an order lookups no longer expect. When the
 * recorded version is stale, rebuild the indexes without blocking writes, then record the new
 * version. Every other deploy this is one query.
 */
export async function refreshStaleCollation(
  options: { databaseUrl?: string; sql?: MigrationSql; log?: (message: string) => void } = {},
): Promise<CollationOutcome> {
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;
  if (!options.sql && !databaseUrl) throw new Error('DATABASE_URL is required for migrations');
  const log = options.log ?? ((message: string) => console.log(`[migrate] ${message}`));
  const owned = !options.sql;
  const sql = options.sql ?? postgres(databaseUrl!, { max: 1, onnotice: () => {} });
  // A session lock and REINDEX CONCURRENTLY both need one connection outside any transaction.
  const conn = await sql.reserve();
  try {
    const [server] = await conn`SELECT current_setting('server_version_num')::int AS version`;
    // pg_database_collation_actual_version arrived in PostgreSQL 15.
    if (!server || server.version < 150000) return 'unsupported';
    await conn`SELECT pg_advisory_lock(${ORBIT_COLLATION_LOCK_KEY})`;
    try {
      const stale = await conn<{ name: string; recorded: string; actual: string }[]>`
        SELECT datname AS name, datcollversion AS recorded,
          pg_database_collation_actual_version(oid) AS actual
        FROM pg_database
        WHERE datname IN (current_database(), 'template1', 'postgres')
          AND datcollversion IS DISTINCT FROM pg_database_collation_actual_version(oid)
          AND datcollversion IS NOT NULL
          AND pg_database_collation_actual_version(oid) IS NOT NULL`;
      const [database] = await conn<{ name: string }[]>`SELECT current_database() AS name`;
      const own = stale.find((entry) => entry.name === database?.name);
      if (own) {
        log(`collation changed from ${own.recorded} to ${own.actual}; rebuilding indexes.`);
        try {
          await conn`REINDEX DATABASE CONCURRENTLY ${conn(own.name)}`;
        } catch (error) {
          // A failed concurrent rebuild leaves invalid copies behind; the next deploy retries.
          const leftovers = await conn<{ name: string }[]>`
            SELECT c.oid::regclass::text AS name FROM pg_index i
            JOIN pg_class c ON c.oid = i.indexrelid
            WHERE NOT i.indisvalid AND c.relname ~ '_cc(new|old)[0-9]*$'`;
          for (const index of leftovers)
            await conn.unsafe(`DROP INDEX CONCURRENTLY IF EXISTS ${index.name}`);
          log(`rebuilding indexes failed; the version stays stale: ${String(error)}`);
          return 'failed';
        }
        await conn`ALTER DATABASE ${conn(own.name)} REFRESH COLLATION VERSION`;
        log(`collation version of ${own.name} is now ${own.actual}.`);
      }
      // New databases copy template1, and health checks connect to postgres. Both hold no
      // Orbit data to rebuild, so recording the new version stops their warnings.
      for (const other of stale) {
        if (other.name === database?.name) continue;
        try {
          await conn`ALTER DATABASE ${conn(other.name)} REFRESH COLLATION VERSION`;
        } catch (error) {
          log(`could not refresh ${other.name}: ${String(error)}`);
        }
      }
      return own ? 'refreshed' : 'current';
    } finally {
      await conn`SELECT pg_advisory_unlock(${ORBIT_COLLATION_LOCK_KEY})`;
    }
  } finally {
    conn.release();
    if (owned) await sql.end();
  }
}

async function main(): Promise<void> {
  await migrateDatabase();
  // Maintenance must not block a deploy: an error is logged and retried on the next one.
  await refreshStaleCollation().catch((error: unknown) => {
    console.error('[migrate] collation check failed', error);
  });
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error('[migrate] failed', error);
    process.exit(1);
  });
}
