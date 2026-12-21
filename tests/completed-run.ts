import type { Sql } from 'postgres';

/** Going live needs a finished run of the version the agent would use. */
export async function completeRun(sql: Sql, agentId: string) {
  const [run] = await sql<{ id: string }[]>`
    INSERT INTO simulation_runs(agent_id, configuration_id, input, actor, status, result, expires_at, finished_at)
    SELECT c.agent_id, c.id, 'Readiness check', 'test', 'completed',
      '{"actions":[],"steps":[],"error":null}'::jsonb, now(), now()
    FROM agent_configurations c JOIN agents a ON a.id = c.agent_id
    WHERE a.id = ${agentId} AND c.id = coalesce(a.pinned_configuration_id, c.id)
    ORDER BY c.version DESC LIMIT 1
    RETURNING id`;
  return run!.id;
}
