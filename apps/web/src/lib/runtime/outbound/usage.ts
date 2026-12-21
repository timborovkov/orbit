import { sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { usageCounters } from '@/lib/schema';

/** Increment outbound usage counters after a successful external send. */
export async function recordOutboundUsage(
  store: Tx,
  agentId: string,
  count = 1,
  today = new Date().toISOString().slice(0, 10),
) {
  await store
    .insert(usageCounters)
    .values([
      {
        agentId,
        period: 'day',
        periodStart: today,
        outboundActions: count,
      },
      {
        agentId,
        period: 'month',
        periodStart: `${today.slice(0, 7)}-01`,
        outboundActions: count,
      },
    ])
    .onConflictDoUpdate({
      target: [usageCounters.agentId, usageCounters.period, usageCounters.periodStart],
      set: {
        outboundActions: sql`${usageCounters.outboundActions} + ${count}`,
      },
    });
}
