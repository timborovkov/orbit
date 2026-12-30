import 'server-only';

import { sql } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';

const PAGE = 30;

export type ConversationState =
  'waiting' | 'unconfirmed' | 'failed' | 'stopped' | 'sending' | 'answered' | 'dropped' | 'open';

/** What became of the newest answer in a conversation: `i` its request, `o` its delivery. */
const answerState = sql`CASE
  WHEN i.id IS NULL THEN 'open'
  WHEN i.review_status = 'pending' THEN 'waiting'
  WHEN o.status = 'failed' AND (o.provider_result->>'outcome' = 'uncertain'
    OR o.reason LIKE 'Delivery could not be confirmed.%') THEN 'unconfirmed'
  WHEN o.status = 'sent' THEN 'answered'
  WHEN o.status IN ('failed', 'blocked') THEN 'failed'
  WHEN i.review_status = 'rejected' OR i.decision IN ('deny', 'suppressed') THEN 'dropped'
  ELSE 'sending' END`;

/**
 * Everyone the agent writes with, whichever way, one line for each conversation. What waits for
 * the administrator comes first, then the newest.
 */
export async function listConversations(agentId: string, page = 1) {
  await requireAdmin();
  const rows = await db().execute<{
    kind: 'email' | 'dm' | 'x';
    id: string;
    who: string;
    subject: string | null;
    line: string;
    /** The last line is the agent's. */
    own: boolean;
    state: ConversationState;
    at: string;
  }>(sql`
    WITH mail AS (
      SELECT DISTINCT ON (thread_id) thread_id, id, sender, subject, body, received_at
      FROM email_messages WHERE agent_id = ${agentId}
      ORDER BY thread_id, received_at DESC, id DESC
    ), mail_answers AS (
      SELECT DISTINCT ON (m.thread_id) m.thread_id, m.id AS message_id, i.payload->>'draft' AS draft,
        ${answerState} AS state
      FROM action_intents i
      JOIN email_messages m ON m.agent_id = i.agent_id AND m.id::text = i.payload->>'emailMessageId'
      LEFT JOIN outbound_actions o ON o.intent_id = i.id
      WHERE i.agent_id = ${agentId} AND i.action_type = 'email.send'
        AND i.idempotency_key NOT LIKE 'followup:%:draft'
        AND (i.session_id IS NULL OR i.decision <> 'suppressed')
      ORDER BY m.thread_id, (i.review_status = 'pending') IS TRUE DESC, m.received_at DESC,
        i.created_at DESC
    ), dms AS (
      SELECT DISTINCT ON (m.thread_id) m.thread_id, m.id, m.body, m.sender_id = m.account_id AS own
      FROM x_dm_messages m WHERE m.agent_id = ${agentId}
      ORDER BY m.thread_id, m.occurred_at DESC, m.event_id::numeric DESC
    ), dm_answers AS (
      SELECT DISTINCT ON (m.thread_id) m.thread_id, m.id AS message_id, ${answerState} AS state
      FROM x_dm_messages m JOIN action_intents i ON i.id = m.intent_id
      LEFT JOIN outbound_actions o ON o.intent_id = i.id
      WHERE m.agent_id = ${agentId}
      ORDER BY m.thread_id, (i.review_status = 'pending') IS TRUE DESC, m.occurred_at DESC,
        m.event_id::numeric DESC
    ), replies AS (
      SELECT DISTINCT ON (r.post_id) r.id, r.post_id, r.created_at, r.source_event_id, x.status,
        coalesce(x.final_text,
          (SELECT body FROM x_reply_review_edits WHERE review_id = r.id ORDER BY revision DESC LIMIT 1),
          r.original_draft) AS draft
      FROM x_reply_reviews r
      LEFT JOIN x_reply_review_outcomes x ON x.review_id = r.id AND x.agent_id = r.agent_id
      WHERE r.agent_id = ${agentId}
      ORDER BY r.post_id, (x.review_id IS NULL) DESC, (x.status = 'posted') DESC, r.created_at DESC
    ), listed AS (
      SELECT 'email' AS kind, mail.thread_id::text AS id, mail.sender AS who, mail.subject,
        CASE WHEN a.message_id = mail.id AND a.state IN ('answered', 'sending')
          THEN a.draft ELSE mail.body END AS line,
        (a.message_id = mail.id AND a.state IN ('answered', 'sending')) IS TRUE AS own,
        CASE WHEN a.message_id = mail.id OR a.state = 'waiting' THEN a.state ELSE 'open' END AS state,
        mail.received_at AS at
      FROM mail LEFT JOIN mail_answers a ON a.thread_id = mail.thread_id
      UNION ALL
      SELECT 'dm', t.id::text, coalesce('@' || t.peer_handle, 'X account ' || t.peer_id), NULL,
        dms.body, dms.own IS TRUE,
        CASE WHEN a.state = 'waiting' THEN 'waiting' WHEN t.opted_out_event_id IS NOT NULL THEN 'stopped'
          WHEN dms.own THEN 'answered' WHEN a.message_id = dms.id THEN a.state ELSE 'open' END,
        t.last_message_at
      FROM x_dm_threads t
      JOIN x_reply_credentials c ON c.agent_id = t.agent_id AND c.user_id = t.account_id
      LEFT JOIN dms ON dms.thread_id = t.id
      LEFT JOIN dm_answers a ON a.thread_id = t.id
      WHERE t.agent_id = ${agentId}
      UNION ALL
      SELECT 'x', r.id::text, coalesce('@' || e.author_username, e.author_name, e.author_id), NULL,
        CASE WHEN r.status = 'posted' THEN r.draft ELSE e.text END, (r.status = 'posted') IS TRUE,
        CASE WHEN r.status IS NULL THEN 'waiting' WHEN r.status = 'posted' THEN 'answered'
          ELSE 'dropped' END,
        r.created_at
      FROM replies r JOIN source_events e ON e.id = r.source_event_id AND e.agent_id = ${agentId}
    )
    SELECT kind, id, who, nullif(subject, '') AS subject, left(coalesce(line, ''), 400) AS line, own,
      state, at FROM listed
    ORDER BY (state = 'waiting') DESC, at DESC, id LIMIT ${PAGE + 1} OFFSET ${(page - 1) * PAGE}`);
  return {
    items: rows.slice(0, PAGE).map((row) => ({ ...row, at: new Date(row.at).toISOString() })),
    more: rows.length > PAGE,
  };
}
export type ConversationLine = Awaited<ReturnType<typeof listConversations>>['items'][number];
