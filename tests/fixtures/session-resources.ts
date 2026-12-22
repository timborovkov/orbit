import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { closeDb } from '@/lib/db';
import { completeJob } from '@/lib/queue/jobs';
import { runSession } from '@/lib/runtime/sessions/engine';
import { SESSION_JOB_TYPE } from '@/lib/runtime/sessions/types';

import { type ModelRequest, scriptedModel } from '../session-fixtures';

/*
 * One try in which the agent uses its skill and every connected tool once. The job is claimed as
 * it is made, so the worker that runs beside the browser cannot take it.
 */
const [agentId, configurationId, skill, text] = process.argv.slice(2) as [
  string,
  string,
  string,
  string,
];
const sql = postgres(process.env.DATABASE_URL!);
const names = ({ tools }: ModelRequest) => (tools ?? []).map((tool) => tool.function.name);
const model = scriptedModel((request) =>
  model.requests.length > 1
    ? { text: 'Both connections answered.' }
    : {
        calls: [
          ['load_skill', { name: skill }],
          ...names(request).flatMap((name): [string, unknown][] =>
            name.startsWith('mcp_') ? [[name, {}]] : [],
          ),
        ],
      },
);
try {
  const job = await sql.begin(async (tx) => {
    const [session] = await tx<{ id: string }[]>`
      INSERT INTO agent_sessions(agent_id, configuration_id, kind, simulated, status, objective, actor)
      VALUES (${agentId}, ${configurationId}, 'playground', true, 'sleeping', '', 'fixture')
      RETURNING id`;
    await tx`INSERT INTO session_inbox(session_id, key, source, type, body)
      VALUES (${session.id}, ${randomUUID()}, 'administrator', 'message', ${text})`;
    const payload = { agentId, sessionId: session.id };
    const [{ id }] = await tx<{ id: string }[]>`
      INSERT INTO jobs(type, payload, status, claimed_by, claimed_at, claim_expires_at, idempotency_key)
      VALUES (${SESSION_JOB_TYPE}, ${tx.json(payload)}, 'claimed', 'fixture', now(),
        now() + interval '5 minutes', ${randomUUID()})
      RETURNING id`;
    await tx`UPDATE agent_sessions SET job_id = ${id} WHERE id = ${session.id}`;
    return { id, payload };
  });
  await runSession(job, new AbortController().signal, { fetchImpl: model.fetchImpl });
  await completeJob(job.id, 'fixture');
} finally {
  await sql.end();
  await closeDb();
}
