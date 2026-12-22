import { sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { recordOptOut } from '@/lib/policy/do-not-contact';
import type { ActionIntent, ChannelAction } from '@/lib/runtime/channels/types';
import { DM_ACTION, dmFooter, dmPeer, dmReady } from '@/lib/runtime/x/dm/input';
import { inspectDmThread } from '@/lib/runtime/x/dm/preflight';
import { sendDm } from '@/lib/runtime/x/dm/provider';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { xReader } from '@/lib/runtime/x/reads';
import { OTHER_AGENT_ACCOUNT, runByAnotherAgent } from '@/lib/runtime/x/reply';

async function target(tx: Tx, intent: ActionIntent) {
  const p = intent.payload;
  const [m] = await tx.execute<{
    draft: string;
    peer_id: string;
    conversation_id: string;
    account_id: string;
    automatic: boolean;
    syncing: boolean;
  }>(sql`
    SELECT m.draft,t.peer_id,t.conversation_id,m.account_id,(c.dm_reply_mode='automatic' AND c.dm_automatic_since<=m.occurred_at AND NOT m.review_required) IS TRUE AS automatic,c.dm_page_token IS NOT NULL AS syncing
    FROM x_dm_messages m JOIN x_dm_threads t ON t.id=m.thread_id
    JOIN x_reply_credentials c ON c.agent_id=m.agent_id AND c.user_id=m.account_id AND c.connection_id=m.connection_id
    WHERE m.agent_id=${intent.agentId} AND m.id::text=${String(p.messageId)} AND m.intent_id=${intent.id}
      AND m.event_id=${String(p.eventId)} AND m.account_id=${String(p.accountId)}
      AND m.connection_id::text=${String(p.connectionId)} AND t.conversation_id=${String(p.conversationId)}
      AND t.id::text=${String(p.threadId)} AND m.sender_id=t.peer_id AND m.sender_id<>m.account_id
      AND t.opted_out_event_id IS NULL AND c.revoked_at IS NULL AND c.dm_enabled_at IS NOT NULL
      AND c.dm_replies_since<=m.occurred_at AND c.dm_reply_mode<>'disabled'
      AND c.ai_reply_approved_at IS NOT NULL AND c.ai_reply_approved_by IS NOT NULL
      AND c.oauth_scopes @> ARRAY['dm.read','dm.write']::text[]`);
  return m &&
    m.draft?.endsWith(dmFooter) &&
    dmPeer(m.conversation_id, m.account_id, m.peer_id) === m.peer_id &&
    intent.idempotencyKey === DM_ACTION + ':' + String(p.messageId) &&
    intent.recipients.length === 1 &&
    intent.recipients[0] === 'x:' + m.peer_id
    ? m
    : null;
}

const unavailable =
  'DM reply blocked. Check the original account, thread, opt-out, scopes and X approval.';
export async function validateDmApproval(tx: Tx, intent: ActionIntent) {
  const message = await target(tx, intent);
  if (!message) return unavailable;
  if (await runByAnotherAgent(tx, intent.agentId, message.peer_id)) return OTHER_AGENT_ACCOUNT;
}
export const prepareDmDelivery: ChannelAction['prepareDelivery'] = async (tx, outbound, intent) => {
  const message = await target(tx, intent);
  if (!message || (!message.automatic && intent.reviewStatus !== 'approved'))
    return { error: unavailable };
  if (await runByAnotherAgent(tx, intent.agentId, message.peer_id))
    return { error: OTHER_AGENT_ACCOUNT };
  if (message.syncing)
    return {
      error: 'Waiting for DM history to finish syncing.',
      deferUntil: new Date(Date.now() + 60_000),
    };
  const credential = await getXUserToken(tx, outbound.agentId, false);
  if (!credential.token || !dmReady(credential.connection.oauthScopes))
    return { error: unavailable };
  const token = credential.token;
  return {
    recipients: intent.recipients,
    send: async (signal) => {
      const check = await inspectDmThread(
        token,
        message.conversation_id,
        message.peer_id,
        String(intent.payload.eventId),
        AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        xReader(intent.agentId, tx),
      );
      if (!check.ok) {
        if (check.optOut) {
          await tx.execute(
            sql`UPDATE x_dm_threads SET opted_out_event_id=${check.optOut} WHERE agent_id=${intent.agentId} AND id=${String(intent.payload.threadId)}`,
          );
          await recordOptOut(tx, {
            recipient: `x:${message.peer_id}`,
            evidence: `X direct message ${check.optOut}`,
            actor: 'system:x-dm',
            agentId: intent.agentId,
          });
        }
        return check;
      }
      const outcome = await sendDm(
        token,
        message.conversation_id,
        message.draft,
        signal,
        xReader(intent.agentId, tx),
      );
      if (outcome.ok)
        await tx.execute(sql`INSERT INTO x_dm_messages(thread_id,agent_id,account_id,connection_id,event_id,sender_id,occurred_at,body,status)
      SELECT thread_id,agent_id,account_id,connection_id,${outcome.id},account_id,now(),draft,'History'
      FROM x_dm_messages WHERE intent_id=${intent.id} ON CONFLICT(agent_id,account_id,event_id) DO NOTHING`);
      return outcome;
    },
  };
};
