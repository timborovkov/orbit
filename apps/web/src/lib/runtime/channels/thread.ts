import { sql } from 'drizzle-orm';

import { db } from '@/lib/db';

/** Read a bounded conversation from the current run's own channel and account. */
export async function loadChannelThread(agentId: string, runId: string) {
  const messages = await db().execute<{ author: string | null; text: string }>(sql`
    WITH current AS (
      SELECT * FROM source_events WHERE agent_id = ${agentId} AND run_id = ${runId}
    ), history AS (
      SELECT previous.provider_event_id, coalesce(previous.author_name, previous.author_username) AS author,
        left(previous.text, 1_000) AS text
      FROM current
      JOIN source_events previous ON previous.agent_id = current.agent_id
        AND previous.provider = current.provider
        AND previous.account_id IS NOT DISTINCT FROM current.account_id
        AND previous.thread_id = current.thread_id
      WHERE previous.id <> current.id AND previous.ingested_at <= current.ingested_at
        AND coalesce(previous.provider_created_at, previous.ingested_at)
          <= coalesce(current.provider_created_at, current.ingested_at)
      ORDER BY coalesce(previous.provider_created_at, previous.ingested_at) DESC, previous.id DESC
      LIMIT (SELECT CASE WHEN payload->'threadParent'->>'text' IS NULL THEN 6 ELSE 5 END FROM current)
    )
    SELECT author, text FROM history
    UNION ALL
    SELECT current.payload->'threadParent'->>'author', left(current.payload->'threadParent'->>'text', 1_000)
    FROM current
    WHERE current.payload->'threadParent'->>'text' IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM history WHERE provider_event_id = current.payload->'threadParent'->>'id')
  `);
  return messages.reverse();
}
