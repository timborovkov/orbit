import { and, eq, inArray, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { actionIntents, outboundActions } from '@/lib/schema';

export async function loadConfirmedXParents(
  tx: Tx,
  agentId: string,
  accountId: string,
  ids: string[],
) {
  if (!ids.length) return [];
  return tx
    .select({ id: outboundActions.providerMessageId, text: outboundActions.body })
    .from(outboundActions)
    .innerJoin(actionIntents, eq(actionIntents.id, outboundActions.intentId))
    .where(
      and(
        eq(outboundActions.agentId, agentId),
        eq(outboundActions.actionType, X_POST_ACTION),
        eq(outboundActions.status, 'sent'),
        sql`not (coalesce(${actionIntents.payload}->>'richDraft','false') = 'true' AND ${outboundActions.body} LIKE E'Repost:\\n%')`,
        inArray(outboundActions.providerMessageId, ids),
        sql`${actionIntents.payload}->>'accountId' = ${accountId}`,
      ),
    );
}
