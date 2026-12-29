import { eq, sql } from 'drizzle-orm';

import { type Db, db, type Tx } from '@/lib/db';
import { agentTregKey } from '@/lib/runtime/treg/catalog';
import { agents, tregUsage } from '@/lib/schema';

/** Reserved for one call when the agent has no Treg limit, until the real charge is known. */
const UNLIMITED_RESERVE_MICRO = 1_000_000;

/**
 * The most one search, page read or suggested lookup may cost. They cost well under a cent, so a
 * call that never confirms its charge holds this much and leaves the rest of the limit usable.
 */
export const SMALL_CALL_MICRO = 50_000;

export async function tregKeyOf(store: Db | Tx, agentId: string) {
  // A key that cannot be decrypted counts as missing.
  return await agentTregKey(store, agentId).catch(() => undefined);
}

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
/**
 * Hold money for one call, at most `most`. `earlier` is the call this action already made, before a
 * crash. A call that Treg might serve `free` goes on with a ceiling of 0.
 */
export async function reserveTregCall(
  agentId: string,
  intentId: string,
  { free, most }: { free: boolean; most?: number },
) {
  return await db().transaction(async (tx) => {
    // The first takes the agent's lock, and a transaction runs its queries in this order.
    const [allowance, [earlier]] = await Promise.all([
      tregAllowance(tx, agentId),
      tx.select().from(tregUsage).where(eq(tregUsage.intentId, intentId)),
    ]);
    if (earlier) return { earlier };
    const ceiling =
      most === undefined || allowance === null ? (most ?? allowance) : Math.min(allowance, most);
    const key = await tregKeyOf(tx, agentId);
    if (!key || (ceiling === 0 && !free)) return {};
    await tx
      .insert(tregUsage)
      .values({ intentId, agentId, reservedMicro: ceiling ?? UNLIMITED_RESERVE_MICRO });
    return { held: { key, ceiling } };
  });
}

export async function finishTregCall(
  intentId: string,
  status: 'completed' | 'unconfirmed',
  excerpt?: string,
) {
  await db()
    .update(tregUsage)
    .set({ status, excerpt: excerpt?.slice(0, 2000) })
    .where(eq(tregUsage.intentId, intentId));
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
