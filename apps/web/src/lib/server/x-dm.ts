import 'server-only';
import { and, eq, sql } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db, type Tx } from '@/lib/db';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { DM_ACTION, DM_POLL, type dmMode } from '@/lib/runtime/x/dm/input';
import { scheduleXWork } from '@/lib/runtime/x/work';
import { agents, audit, xReplyCredentials } from '@/lib/schema';

export async function saveDmSettings(
  actor: string,
  agentId: string,
  connectionId: string,
  enabled: boolean,
  mode: typeof dmMode._output,
  store?: Tx,
) {
  const save = async (tx: Tx) => {
    const agent = await lockApprovalAgent(tx, agentId);
    const where = and(
      eq(xReplyCredentials.agentId, agentId),
      eq(xReplyCredentials.connectionId, connectionId),
    );
    const [c] = await tx.select().from(xReplyCredentials).where(where);
    if (!c || !agent) return { error: 'The X connection changed. Reload settings.' };
    const now = new Date();
    const active = enabled && mode !== 'disabled';
    await tx
      .update(xReplyCredentials)
      .set({
        dmEnabledAt: enabled ? (c.dmEnabledAt ?? now) : null,
        dmReplyMode: enabled ? mode : 'disabled',
        dmRepliesSince: active ? (c.dmRepliesSince ?? now) : null,
        dmAutomaticSince: active && mode === 'automatic' ? (c.dmAutomaticSince ?? now) : null,
        ...(!enabled
          ? {
              dmPageToken: null,
              dmHighWater: null,
              dmWatermark: null,
              dmPollResult: null,
              dmPolledAt: null,
            }
          : {}),
      })
      .where(where);
    const grants = new Set(agent.enabledTools);
    if (active) grants.add(DM_ACTION);
    else grants.delete(DM_ACTION);
    await tx
      .update(agents)
      .set({ enabledTools: [...grants] })
      .where(eq(agents.id, agentId));
    if (Boolean(c.dmEnabledAt) !== enabled) await scheduleXWork(tx, agentId, true, DM_POLL);
    await tx.insert(audit).values({
      actor,
      action:
        'Updated X DM inbox and reply mode for @' +
        c.username +
        ' (' +
        (enabled ? mode : 'off') +
        ')',
    });
    return { message: 'DM settings saved.' };
  };
  return store ? save(store) : db().transaction(save);
}

export async function getDmInbox(
  agentId: string,
  threadId?: string,
  threadPage = 1,
  messagePage = 1,
  focusIntentId?: string,
) {
  await requireAdmin();
  if (focusIntentId && threadId) {
    const [focus] = await db().execute<{ thread_page: number; message_page: number }>(sql`
      SELECT 1+(SELECT count(*)::int/30 FROM x_dm_threads other
        WHERE other.agent_id=t.agent_id AND other.account_id=t.account_id AND
          (other.last_message_at>t.last_message_at OR (other.last_message_at=t.last_message_at AND other.id<t.id))) AS thread_page,
        1+(SELECT count(*)::int/50 FROM x_dm_messages newer WHERE newer.thread_id=m.thread_id
          AND (newer.occurred_at,newer.event_id::numeric)>(m.occurred_at,m.event_id::numeric)) AS message_page
      FROM x_dm_messages m JOIN x_dm_threads t ON t.id=m.thread_id
      JOIN x_reply_credentials c ON c.agent_id=m.agent_id AND c.user_id=m.account_id
      WHERE m.agent_id=${agentId} AND m.thread_id=${threadId} AND m.intent_id=${focusIntentId}`);
    if (focus) {
      threadPage = focus.thread_page;
      messagePage = focus.message_page;
    }
  }
  const threads = await db().execute<{
    id: string;
    peer: string;
    person_id: string;
    opted_out: boolean;
  }>(sql`
    SELECT t.id,coalesce('@'||t.peer_handle,t.peer_id) AS peer,i.person_id,t.opted_out_event_id IS NOT NULL AS opted_out
    FROM x_dm_threads t JOIN person_identities i ON i.id=t.identity_id JOIN x_reply_credentials c
    ON c.agent_id=t.agent_id AND c.user_id=t.account_id WHERE t.agent_id=${agentId}
    ORDER BY t.last_message_at DESC,t.id LIMIT 31 OFFSET ${(threadPage - 1) * 30}`);
  const selected = threadId ?? threads[0]?.id;
  const messages = selected
    ? await db().execute<{
        id: string;
        thread_id: string;
        self: boolean;
        body: string;
        draft: string | null;
        status: string;
        occurred_at: string;
        intent_id: string | null;
        provider_id: string | null;
        reason: string | null;
        can_review: boolean;
      }>(sql`
    SELECT m.id,m.thread_id,m.sender_id=m.account_id AS self,m.body,m.draft,
      CASE WHEN o.status='failed' AND (o.provider_result->>'outcome'='uncertain' OR o.reason LIKE 'Delivery could not be confirmed.%') THEN 'Delivery unconfirmed'
        ELSE coalesce(o.status,i.review_status,m.status) END AS status,m.occurred_at,m.intent_id,
      o.provider_message_id AS provider_id,o.reason,
      (i.review_status='pending' AND c.revoked_at IS NULL AND c.ai_reply_approved_at IS NOT NULL AND c.ai_reply_approved_by IS NOT NULL
      AND c.oauth_scopes @> ARRAY['dm.read','dm.write']::text[] AND c.connection_id=m.connection_id AND t.opted_out_event_id IS NULL AND c.dm_replies_since<=m.occurred_at AND c.dm_reply_mode<>'disabled') IS TRUE AS can_review
    FROM x_dm_messages m JOIN x_reply_credentials c ON c.agent_id=m.agent_id AND c.user_id=m.account_id
    JOIN x_dm_threads t ON t.id=m.thread_id LEFT JOIN action_intents i ON i.id=m.intent_id
    LEFT JOIN outbound_actions o ON o.intent_id=i.id
    WHERE m.agent_id=${agentId} AND m.thread_id=${selected}
    ORDER BY m.occurred_at DESC,m.event_id::numeric DESC LIMIT 51 OFFSET ${(messagePage - 1) * 50}`)
    : [];
  return {
    threads: threads.slice(0, 30),
    messages: messages.slice(0, 50).reverse(),
    selected,
    threadPage,
    messagePage,
    moreThreads: threads.length > 30,
    moreMessages: messages.length > 50,
  };
}

/** One private conversation, found by itself or by a request that belongs to it. */
export async function getDmConversation(
  agentId: string,
  at: { thread?: string; intent?: string; page: number },
) {
  await requireAdmin();
  const [peer] = await db().execute<{
    id: string;
    name: string;
    contact: string;
    personId: string;
    optedOut: boolean;
  }>(sql`
    SELECT t.id, coalesce('@' || t.peer_handle, 'X account ' || t.peer_id) AS name,
      'x:' || t.peer_id AS contact, i.person_id AS "personId",
      t.opted_out_event_id IS NOT NULL AS "optedOut"
    FROM x_dm_threads t JOIN person_identities i ON i.id = t.identity_id
    JOIN x_reply_credentials c ON c.agent_id = t.agent_id AND c.user_id = t.account_id
    WHERE t.agent_id = ${agentId} AND (t.id = ${at.thread ?? null}
      OR (${at.thread ?? null}::uuid IS NULL AND t.id = (SELECT thread_id FROM x_dm_messages
        WHERE agent_id = ${agentId} AND intent_id = ${at.intent ?? null})))`);
  if (!peer) return null;
  return { ...(await getDmInbox(agentId, peer.id, 1, at.page, at.intent)), peer };
}
