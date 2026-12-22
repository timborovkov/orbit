import postgres from 'postgres';

import { closeDb } from '@/lib/db';
import { runSession } from '@/lib/runtime/sessions/engine';

import { drainSessions, type Reply, scriptedModel } from '../session-fixtures';

/*
 * Answers one agent's sessions as the worker would, with replies from the command line. The
 * browser lets go of the second half of the first answer after it has seen the first half, so
 * its assertions do not depend on timing.
 */
const [agentId, script] = process.argv.slice(2) as [string, string];
const replies = JSON.parse(script) as Reply[];
const sql = postgres(process.env.DATABASE_URL!);
const model = scriptedModel(
  () => replies.shift() ?? { text: 'Done.' },
  async () => void (await Bun.stdin.text()),
);
try {
  await drainSessions(sql, agentId, (job) =>
    runSession(job, new AbortController().signal, { fetchImpl: model.fetchImpl, preview: true }),
  );
} finally {
  await sql.end();
  await closeDb();
}
