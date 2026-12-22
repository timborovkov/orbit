import { closeDb, db, sqlClient } from '@/lib/db';
import { createSession, postEvent } from '@/lib/runtime/sessions/store';

const sql = sqlClient();
try {
  // The CI job provisions a disposable, migrated database and deliberately supplies no API key.
  const [agent] =
    await sql`INSERT INTO agents(name, mission) VALUES ('Worker smoke', 'Test fixture') RETURNING id`;
  const [config] = await sql`
    INSERT INTO agent_configurations(agent_id, version, config, actor)
    SELECT ${agent.id}, 1, config || '{"name": "Worker smoke"}', 'smoke' FROM templates WHERE id='support' RETURNING id
  `;
  const sessionId = await db().transaction(async (tx) => {
    const id = await createSession(tx, {
      agentId: agent.id,
      configurationId: config.id,
      kind: 'playground',
      simulated: true,
      objective: '',
      actor: 'smoke',
    });
    await postEvent(tx, id, {
      key: 'smoke',
      source: 'administrator',
      type: 'message',
      body: 'Synthetic smoke fixture',
    });
    return id;
  });

  for (let attempt = 0; attempt < 60; attempt++) {
    const [result] = await sql`
      SELECT s.status, s.last_error, j.status AS job_status, j.claimed_by
      FROM agent_sessions s JOIN jobs j ON j.payload->>'sessionId' = s.id::text
      WHERE s.id = ${sessionId} ORDER BY j.created_at LIMIT 1
    `;
    if (result?.job_status === 'completed') {
      if (
        result.status !== 'failed' ||
        !result.last_error?.startsWith('No OpenRouter credential available.') ||
        result.claimed_by !== 'ci-smoke'
      ) {
        throw new Error('Worker fixture reached an unexpected outcome');
      }
      console.info('Worker claimed and processed the fixture.');
      break;
    }
    if (attempt === 59) throw new Error('Worker did not complete the fixture in time');
    await Bun.sleep(500);
  }
} finally {
  await closeDb();
}
