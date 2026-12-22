import type { Sql } from 'postgres';

const optionalTables = [
  'configuration_tags',
  'x_followers',
  'x_follower_sync',
  'x_following_dispatch',
  'x_following_search_usage',
  'x_following',
  'x_following_sync',
  'agent_treg_credentials',
  'treg_usage',
  'x_dm_messages',
  'x_dm_threads',
  'x_oauth_attempts',
  'person_email_confirmations',
  'agent_introduction_recipients',
  'routine_responses',
  'publication_metrics',
  'x_reply_review_edits',
  'x_reply_review_outcomes',
  'x_reply_reviews',
  'browser_accounts',
  'browser_profiles',
  'browser_leases',
  'browser_steps',
  'browser_sites',
  'do_not_contact',
  'agent_schedules',
  'agent_sessions',
  'session_entries',
  'session_inbox',
  'session_tool_calls',
  'configuration_proposals',
];

/** Truncate dependent tables together when a fixture runs against either feature schema. */
export async function truncateWorkspaceFixtures(sql: Sql, tableList: string) {
  const tables = tableList.split(',').map((name) => name.trim());
  const present = await sql<{ name: string }[]>`
    SELECT name FROM unnest(${optionalTables}::text[]) AS options(name)
    WHERE to_regclass(name) IS NOT NULL
  `;
  const all = sql([...new Set([...tables, ...present.map(({ name }) => name)])]);
  // The worker may still hold rows of the test before, and the two can wait for each other.
  for (let attempt = 1; ; attempt += 1)
    try {
      await sql`TRUNCATE ${all}`;
      return;
    } catch (error) {
      if (attempt === 5 || (error as { code?: string }).code !== '40P01') throw error;
    }
}
