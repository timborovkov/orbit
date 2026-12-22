import type { Sql } from 'postgres';

import { db } from '@/lib/db';
import { buildEmailDraftInput } from '@/lib/runtime/email/receive';
import { admitRun } from '@/lib/runtime/run-admission';
import { agents, emailMessages } from '@/lib/schema';

/** An email run from before sessions, whose learned facts and commitments still work. */
export async function admitEmailRun(sql: Sql, resendEmailId: string) {
  const runId = await db().transaction(async (tx) => {
    const message = (await tx.select().from(emailMessages)).find(
      (row) => row.resendEmailId === resendEmailId,
    );
    const agent = (await tx.select().from(agents)).find(({ id }) => id === message?.agentId);
    if (!message?.configurationId || !agent) throw new Error('The email is not stored.');
    const admitted = await admitRun(tx, agent, {
      actor: 'system:email',
      configurationId: message.configurationId,
      input: await buildEmailDraftInput(tx, message),
      origin: 'email',
      toolFlow: 'replies',
    });
    // The agent is busy with another run, so this message never got one.
    if (admitted.waitForCapacity) return null;
    if (!admitted.runId) throw new Error(admitted.error ?? 'The run was not admitted.');
    return admitted.runId;
  });
  await sql`UPDATE email_messages SET run_id=${runId} WHERE resend_email_id=${resendEmailId}`;
}
