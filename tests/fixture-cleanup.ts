import type { Sql } from 'postgres';

const optionalTables = [
  'configuration_tags',
  'agent_treg_credentials',
  'treg_usage',
  'x_dm_messages',
  'x_dm_threads',
  'x_oauth_attempts',
  'person_email_confirmations',
  'agent_introduction_recipients',
  'routine_responses',
  'publication_metrics',
];

/** Truncate dependent tables together when a fixture runs against either feature schema. */
export async function truncateWorkspaceFixtures(sql: Sql, tableList: string) {
  const tables = tableList.split(',').map((name) => name.trim());
  const present = await sql<{ name: string }[]>`
    SELECT name FROM unnest(${optionalTables}::text[]) AS options(name)
    WHERE to_regclass(name) IS NOT NULL
  `;
  await sql`TRUNCATE ${sql([...new Set([...tables, ...present.map(({ name }) => name)])])}`;
}
