import { sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { recordOutboundUsage } from '@/lib/runtime/outbound/dispatch';

/** Match only mutually unique self-sent echoes in the original dispatch window.
 * If lookup is incomplete or ambiguous the original dispatch stays terminal. */
export async function reconcileDmDelivery(
  tx: Tx,
  agentId: string,
  accountId: string,
  connectionId: string,
) {
  const rows = await tx.execute(sql`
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
    )
    UPDATE outbound_actions o SET status='sent', reason=NULL, provider='x-api', provider_message_id=matches.event_id,
      provider_result='{"reconciled":true}'::jsonb,completed_at=now(),updated_at=now()
    FROM matches WHERE matches.id=o.id AND echoes=1 AND attempts=1 RETURNING o.id`);
  if (rows.length) await recordOutboundUsage(tx, agentId, rows.length);
}
