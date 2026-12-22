import { eq } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { type actionIntents, agents } from '@/lib/schema';

/** All delivery callers hold the agent lock before checking the current setting. */
export async function manualXReplyActive(tx: Tx, agentId: string) {
  const [agent] = await tx
    .select({ enabled: agents.manualXReplyReview })
    .from(agents)
    .where(eq(agents.id, agentId));
  return agent?.enabled === true;
}

export async function manualXReplyBlocksDelivery(
  tx: Tx,
  intent: Pick<typeof actionIntents.$inferSelect, 'agentId' | 'actionType' | 'movedToManualReview'>,
) {
  return (
    intent.actionType === 'x.reply' &&
    (intent.movedToManualReview || (await manualXReplyActive(tx, intent.agentId)))
  );
}
