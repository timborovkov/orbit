import { sql } from 'drizzle-orm';

import type { Db, Tx } from '@/lib/db';

/**
 * The person behind a People ID, or behind a message or post they wrote. Only people this agent
 * has heard from itself are found, whoever else in the workspace knows them.
 */
export async function resolvePerson(store: Db | Tx, agentId: string, id: string) {
  const [match] = await store.execute<{ personId: string }>(sql`
    SELECT identity.person_id AS "personId"
    FROM person_identities identity
    WHERE identity.id IN (
        SELECT person_identity_id FROM email_messages WHERE agent_id = ${agentId} AND id = ${id}
        UNION ALL
        SELECT person_identity_id FROM source_events WHERE agent_id = ${agentId} AND id = ${id}
        UNION ALL
        SELECT thread.identity_id FROM x_dm_messages message
          JOIN x_dm_threads thread ON thread.id = message.thread_id
          WHERE message.agent_id = ${agentId} AND message.id = ${id})
      OR identity.person_id = ${id} AND (
        EXISTS (SELECT 1 FROM email_messages
          WHERE agent_id = ${agentId} AND person_identity_id = identity.id)
        OR EXISTS (SELECT 1 FROM source_events
          WHERE agent_id = ${agentId} AND person_identity_id = identity.id)
        OR EXISTS (SELECT 1 FROM x_dm_threads
          WHERE agent_id = ${agentId} AND identity_id = identity.id))
    LIMIT 1
  `);
  return match?.personId ?? null;
}
