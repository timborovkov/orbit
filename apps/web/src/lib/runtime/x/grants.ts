import { and, eq, inArray, sql } from 'drizzle-orm';

import type { Db, Tx } from '@/lib/db';
import { X_ENGAGE_GRANT, X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { X_ARRIVAL_KINDS, X_PROVIDER } from '@/lib/runtime/x/types';
import { sourceEvents, xReplyCredentials } from '@/lib/schema';

/** The post a reply answers. Older proposals name it only in their key. */
export function xReplyPostId(intent: {
  payload?: Record<string, unknown> | null;
  idempotencyKey: string;
}) {
  const { postId } = intent.payload ?? {};
  return typeof postId === 'string' ? postId : (intent.idempotencyKey.split(':').at(-1) ?? '');
}

/**
 * The permission an action needs when it is not the action's own. A reply on X is an answer only
 * if Orbit recorded that the author addressed the connected account. Any other reply joins the
 * conversation uninvited, whatever the agent says about it.
 */
export async function xActionGrant(
  store: Db | Tx,
  agentId: string,
  action: { type: string; payload?: Record<string, unknown> | null; idempotencyKey: string },
) {
  if (action.type !== X_REPLY_ACTION) return undefined;
  const [addressed] = await store
    .select({ id: sourceEvents.id })
    .from(sourceEvents)
    .innerJoin(
      xReplyCredentials,
      and(
        eq(xReplyCredentials.agentId, sourceEvents.agentId),
        eq(xReplyCredentials.userId, sourceEvents.accountId),
      ),
    )
    .where(
      and(
        eq(sourceEvents.agentId, agentId),
        eq(sourceEvents.provider, X_PROVIDER),
        eq(sourceEvents.providerEventId, xReplyPostId(action)),
        inArray(sql`${sourceEvents.payload}->>'kind'`, [...X_ARRIVAL_KINDS]),
      ),
    )
    .limit(1);
  return addressed ? X_REPLY_ACTION : X_ENGAGE_GRANT;
}
