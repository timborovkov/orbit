import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Tx } from '@/lib/db';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { xPostId } from '@/lib/runtime/x/reply-input';
import { actionIntents, outboundActions } from '@/lib/schema';

export const xThreadPost = z.object({
  id: xPostId,
  author_id: xPostId,
  conversation_id: xPostId,
  created_at: z.iso.datetime({ offset: true }),
  text: z.string().min(1).max(16000),
});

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
        inArray(outboundActions.providerMessageId, ids),
        sql`${actionIntents.payload}->>'accountId' = ${accountId}`,
      ),
    );
}
