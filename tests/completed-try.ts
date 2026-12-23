import type { Sql } from 'postgres';

/** Going live needs a finished try of the version the agent would use. */
export async function completeTry(sql: Sql, agentId: string) {
  const [session] = await sql<{ id: string }[]>`
    INSERT INTO agent_sessions(agent_id, configuration_id, kind, simulated, status, objective, actor, next_seq)
    SELECT c.agent_id, c.id, 'playground', true, 'sleeping', '', 'test', 2
    FROM agent_configurations c JOIN agents a ON a.id = c.agent_id
    WHERE a.id = ${agentId} AND c.id = coalesce(a.pinned_configuration_id, c.id)
    ORDER BY c.version DESC LIMIT 1
    RETURNING id`;
  await sql`
    INSERT INTO session_entries(session_id, seq, kind, message)
    VALUES (${session!.id}, 1, 'assistant', '{"role":"assistant","content":"Ready."}')`;
  return session!.id;
}
