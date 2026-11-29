import { eq, sql } from 'drizzle-orm';

import { type Db, db, type Tx } from '@/lib/db';
import { agents, tregUsage } from '@/lib/schema';

// Caller holds the agent lock through admission and reservation.
export async function tregAllowance(tx: Tx, agentId: string, exceptIntent?: string) {
  const [agent] = await tx
    .select({ day: agents.tregDailyCents, month: agents.tregMonthlyCents })
    .from(agents)
    .where(eq(agents.id, agentId))
    .for('update');
  if (!agent) return 0;
  if (agent.day === null && agent.month === null) return null;
  const [usage] = await tx.execute<{ day: string; month: string }>(sql`select
    coalesce(sum(coalesce(charged_micro,reserved_micro)) filter(where created_at >= date_trunc('day',now(),'UTC')),0) as day,
    coalesce(sum(coalesce(charged_micro,reserved_micro)),0) as month from treg_usage
    where agent_id=${agentId} ${exceptIntent ? sql`and intent_id <> ${exceptIntent}` : sql``} and created_at >= date_trunc('month',now(),'UTC')`);
  return Math.max(
    0,
    Math.min(
      agent.day === null ? Infinity : agent.day * 10000 - Number(usage?.day),
      agent.month === null ? Infinity : agent.month * 10000 - Number(usage?.month),
    ),
  );
}
export async function settleTreg(
  intentId: string,
  charge: string | null,
  callId: string | null,
  store: Db | Tx = db(),
) {
  const valid = charge !== null && /^\d+$/.test(charge) && Number.isSafeInteger(Number(charge));
  await store
    .update(tregUsage)
    .set({ chargedMicro: valid ? Number(charge) : null, providerCallId: callId?.slice(0, 180) })
    .where(eq(tregUsage.intentId, intentId));
}
