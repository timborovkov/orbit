import { sql } from 'drizzle-orm';

import { checkOutboundBudgets } from '@/lib/budgets';
import type { Tx } from '@/lib/db';
import type { PolicyContext } from '@/lib/policy/gateway';
import { recordOutboundUsage } from '@/lib/runtime/outbound/dispatch';

/** Match only mutually unique self-sent echoes in the original dispatch window.
 * If lookup is incomplete or ambiguous the original dispatch stays terminal. */
export async function reconcileDmDelivery(
  tx: Tx,
  agentId: string,
  accountId: string,
  connectionId: string,
) {
  const rows = await tx.execute<{ day: string; count: number }>(sql`
    WITH matches AS (
      SELECT o.id, echo.event_id,
        count(*) OVER (PARTITION BY o.id) AS echoes,
        count(*) OVER (PARTITION BY echo.id) AS attempts
      FROM x_dm_messages m JOIN outbound_actions o ON o.intent_id=m.intent_id
      JOIN x_dm_messages echo ON echo.thread_id=m.thread_id AND echo.account_id=m.account_id
        AND echo.sender_id=echo.account_id AND echo.connection_id=m.connection_id
        AND echo.occurred_at BETWEEN o.dispatched_at AND o.dispatched_at + interval '2 minutes'
        AND echo.body=m.draft
      WHERE m.agent_id=${agentId} AND m.account_id=${accountId} AND m.connection_id=${connectionId}
        AND o.status='failed' AND o.provider_message_id IS NULL
        AND (o.provider_result->>'outcome'='uncertain' OR o.reason LIKE 'Delivery could not be confirmed.%')
        AND NOT EXISTS(SELECT 1 FROM outbound_actions sent WHERE sent.agent_id=m.agent_id
          AND sent.action_type='x_dm.reply' AND sent.provider_message_id=echo.event_id)
    ), confirmed AS (
    UPDATE outbound_actions o SET status='sent', reason=NULL, provider='x-api', provider_message_id=matches.event_id,
      provider_result='{"reconciled":true}'::jsonb,completed_at=now(),updated_at=now()
    FROM matches WHERE matches.id=o.id AND echoes=1 AND attempts=1 RETURNING (o.dispatched_at AT TIME ZONE 'UTC')::date AS day
    ) SELECT day::text, count(*)::int AS count FROM confirmed GROUP BY day`);
  await Promise.all(rows.map(({ count, day }) => recordOutboundUsage(tx, agentId, count, day)));
}

export async function unconfirmedDmHoldsBudget(tx: Tx, ctx: PolicyContext, outboundId: string) {
  // A DM with a committed dispatch marker may already have reached X. Hold its
  // slot across all outbound channels until the attempt is resolved or ages out.
  const today = new Date().toISOString().slice(0, 10);
  const [held] = await tx.execute<{ day: number; month: number }>(sql`
      SELECT count(*) FILTER (WHERE dispatched_at >= ${today + 'T00:00:00Z'}::timestamptz)::int AS day,
        count(*)::int AS month FROM outbound_actions
      WHERE agent_id=${ctx.agentId} AND id<>${outboundId} AND action_type='x_dm.reply'
        AND dispatched_at>=${today.slice(0, 7) + '-01T00:00:00Z'}::timestamptz AND provider_message_id IS NULL
        AND (status='sending' OR (status='failed' AND
          (provider_result->>'outcome'='uncertain' OR reason LIKE 'Delivery could not be confirmed.%')))`);
  return (
    held.month > 0 &&
    checkOutboundBudgets({
      budgets: ctx.budgets,
      activeRuns: ctx.usage.activeRuns,
      day: { ...ctx.usage, outboundActions: ctx.usage.outboundActions + held.day },
      month: {
        ...ctx.usage.month,
        outboundActions: ctx.usage.month.outboundActions + held.month,
      },
    }) !== null
  );
}
