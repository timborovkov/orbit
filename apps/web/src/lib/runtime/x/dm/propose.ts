import { eq, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import type { OutboundProposal, Session } from '@/lib/runtime/sessions/types';
import { DM_ACTION, DM_WAITING, replyText } from '@/lib/runtime/x/dm/input';
import { OTHER_AGENT_ACCOUNT, runByAnotherAgent } from '@/lib/runtime/x/reply';
import { actionIntents } from '@/lib/schema';

/** An answer to one incoming message that nobody answered yet. The caller holds the agent lock. */
export async function proposeDmReply(
  tx: Tx,
  { agentId, simulated }: Session,
  { messageId, text }: { messageId: string; text: string },
): Promise<OutboundProposal | { error: string }> {
  const [message] = await tx.execute<{
    id: string;
    peer_id: string;
    event_id: string;
    conversation_id: string;
    account_id: string;
    connection_id: string;
    thread_id: string;
    ingested_at: string;
    automatic: boolean;
  }>(sql`
    select m.*,t.peer_id,t.conversation_id,(c.dm_reply_mode='automatic' and c.dm_automatic_since<=m.occurred_at and not m.review_required) is true as automatic
    from x_dm_messages m join x_dm_threads t on t.id=m.thread_id join x_reply_credentials c on c.agent_id=m.agent_id and c.connection_id=m.connection_id and c.user_id=m.account_id
    where m.agent_id=${agentId} and m.id=${messageId} and m.status=${DM_WAITING} and m.intent_id is null
    and m.sender_id=t.peer_id and t.opted_out_event_id is null and c.revoked_at is null and c.dm_enabled_at is not null and c.dm_replies_since<=m.occurred_at
    and c.dm_reply_mode<>'disabled' and c.ai_reply_approved_at is not null and c.oauth_scopes @> array['dm.read','dm.write']::text[] for update of m`);
  if (!message)
    return {
      error:
        'You cannot answer this message. It was answered already, the person opted out, or the X account is not ready for replies.',
    };
  if (await runByAnotherAgent(tx, agentId, message.peer_id)) return { error: OTHER_AGENT_ACCOUNT };
  return {
    candidate: {
      type: DM_ACTION,
      idempotencyKey: `${DM_ACTION}:${message.id}`,
      recipients: ['x:' + message.peer_id],
      requiresReview: !message.automatic,
      // The private text stays with the message; approvals only point at it.
      payload: {
        accountId: message.account_id,
        connectionId: message.connection_id,
        conversationId: message.conversation_id,
        messageId: message.id,
        eventId: message.event_id,
        threadId: message.thread_id,
      },
    },
    respondsTo: new Date(message.ingested_at),
    async onRecorded(intentId) {
      const [intent] = await tx
        .select({ decision: actionIntents.decision })
        .from(actionIntents)
        .where(eq(actionIntents.id, intentId));
      if (simulated || !['allow', 'needs-approval'].includes(intent?.decision ?? '')) return;
      await tx.execute(
        sql`update x_dm_messages set draft=${replyText(text)},intent_id=${intentId},status='Draft' where id=${message.id}`,
      );
    },
  };
}
