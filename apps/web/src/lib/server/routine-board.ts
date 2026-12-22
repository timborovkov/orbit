import 'server-only';

import { sql } from 'drizzle-orm';

import { agentLinks } from '@/lib/agent-links';
import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import type { Outcome } from '@/lib/routine-plan';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import { publishingHistory } from '@/lib/runtime/routines/history';
import { listSchedules } from '@/lib/runtime/schedules/store';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { getMission } from '@/lib/server/mission';
import { plainTextSnippet } from '@/lib/text/plain-snippet';

export interface RoutineItem {
  id: string;
  at: Date;
  author: string | null;
  text: string | null;
  runId: string | null;
  outcome: Outcome;
  /** Its own explanation, or the filter that left the item out. */
  reason: string | null;
  draft: string | null;
}

export interface RoutineWeek {
  found: number;
  read: number;
  chosen: number;
  sent: number;
  /** Left out by a filter before the agent read them. */
  filtered: number;
  recent: RoutineItem[];
}

/** What came in for each routine in the last week, and what the agent did about it. */
async function routineWeeks(agentId: string, since: Date) {
  const actions = [
    ...new Set([
      X_REPLY_ACTION,
      'x.follow',
      'x.unfollow',
      ...channelRoutines().flatMap(({ action }) => (action ? [action] : [])),
    ]),
  ];
  const from = since.toISOString();
  const query = sql`
    WITH mission AS (
      SELECT id FROM agent_sessions WHERE agent_id = ${agentId} AND kind = 'mission'
    ), item AS (
      SELECT CASE coalesce(e.payload->>'kind', '')
          WHEN '' THEN 'x.discovery'
          WHEN 'feed-post' THEN 'x.discovery'
          WHEN 'publication' THEN 'x.publication'
          WHEN 'following' THEN 'x.following'
          WHEN 'mention' THEN 'x.public-replies'
          WHEN 'own-post-reply' THEN 'x.public-replies'
          WHEN 'own-post-quote' THEN 'x.public-replies' END AS routine,
        e.id, e.ingested_at AS at, CASE WHEN e.payload->>'kind' IN ('publication', 'following') THEN NULL
          ELSE '@' || e.author_username END AS author,
        CASE WHEN e.payload->>'kind' IN ('publication', 'following') THEN NULL
          ELSE left(e.text, 500) END AS body,
        e.run_id, e.admission_status = 'rejected' AS refused, e.admission_reason AS refusal,
        NULL::uuid AS intent_id, e.provider_event_id AS target,
        'x:' || e.provider_event_id AS inbox_key,
        -- A post it came across reached it with whatever it was reading.
        e.payload->>'kind' = 'feed-post' AS come_across,
        e.payload ? 'discoveryQueries' AS searched
      FROM source_events e
      WHERE e.agent_id = ${agentId} AND e.provider = 'x' AND e.ingested_at > ${from}
      UNION ALL
      SELECT 'x_dm.inbox', m.id, coalesce(m.ingested_at, m.occurred_at), '@' || t.peer_handle,
        left(m.body, 500), m.id, false, NULL, m.intent_id, NULL, 'x_dm:' || m.id, false, false
      FROM x_dm_messages m JOIN x_dm_threads t ON t.id = m.thread_id
      WHERE m.agent_id = ${agentId} AND m.sender_id = t.peer_id AND m.occurred_at > ${from}
      UNION ALL
      SELECT 'email.inbox', e.id, e.received_at, e.sender, left(e.subject, 500), e.run_id,
        e.skip_reason IS NOT NULL, e.skip_reason, NULL, e.id::text, 'email:' || e.id, false, false
      FROM email_messages e WHERE e.agent_id = ${agentId} AND e.received_at > ${from}
      UNION ALL
      -- What it does unprompted has nothing incoming to show it with.
      SELECT CASE i.action_type WHEN 'x.post' THEN 'x.publication' ELSE 'x.following' END,
        i.id, i.created_at, NULL, NULL, NULL, false, i.payload->>'reason', i.id, NULL, NULL,
        false, false
      FROM action_intents i
      WHERE i.agent_id = ${agentId} AND i.session_id IS NOT NULL AND i.created_at > ${from}
        AND i.action_type IN ('x.post', 'x.follow', 'x.unfollow')
    ), acted AS (
      SELECT i.id, i.run_id, i.review_status, i.created_at, i.session_id IS NOT NULL AS in_session,
        i.payload->>'reason' AS reason, i.payload->>'postId' AS post_id,
        i.payload->>'emailMessageId' AS email_id, o.status,
        coalesce(o.body, i.payload->>'draft',
          CASE i.action_type WHEN 'x.follow' THEN 'Follow @' WHEN 'x.unfollow' THEN 'Unfollow @' END
            || (i.payload->>'username')) AS draft
      FROM action_intents i LEFT JOIN outbound_actions o ON o.intent_id = i.id
      WHERE i.agent_id = ${agentId} AND i.created_at > ${from}
        AND i.action_type IN (${sql.join(
          actions.map((action) => sql`${action}`),
          sql`, `,
        )})
    ), link AS (
      -- One join per key, so that a busy week does not compare every item with every action.
      SELECT item.id AS item_id, acted.id FROM item JOIN acted ON acted.run_id = item.run_id
      UNION SELECT item.id, acted.id FROM item JOIN acted ON acted.id = item.intent_id
      UNION SELECT item.id, acted.id FROM item
        JOIN acted ON acted.in_session AND acted.post_id = item.target
      UNION SELECT item.id, acted.id FROM item
        JOIN acted ON acted.in_session AND acted.email_id = item.target
    ), intent AS (
      SELECT link.item_id, count(*) AS total,
        (array_agg(acted.reason) FILTER (WHERE in_session))[1] AS reason,
        count(*) FILTER (WHERE status = 'sent') AS sent,
        count(*) FILTER (WHERE status IN ('queued', 'sending')) AS leaving,
        count(*) FILTER (WHERE status IN ('failed', 'blocked')) AS failed,
        count(*) FILTER (WHERE review_status = 'pending') AS pending,
        count(*) FILTER (WHERE review_status = 'rejected') AS rejected,
        (array_agg(acted.draft ORDER BY acted.created_at))[1] AS draft
      FROM link JOIN acted USING (id) GROUP BY link.item_id
    ), judged AS (
      SELECT item.*, r.id AS known_run,
        r.id IS NOT NULL OR item.come_across OR intent.total > 0 OR arrival.read AS seen,
        coalesce(item.refusal, intent.reason, r.result->'steps'->-1->'decision'->>'reason') AS reason,
        coalesce(intent.draft, r.result->'actions'->0->>'draft') AS draft,
        CASE
          WHEN coalesce(item.refused, false) THEN 'skipped'
          WHEN intent.sent > 0 THEN 'sent'
          WHEN intent.pending > 0 THEN 'review'
          WHEN intent.leaving > 0 THEN 'sending'
          WHEN intent.failed > 0 THEN 'failed'
          WHEN intent.rejected > 0 THEN 'rejected'
          WHEN intent.total > 0 THEN 'drafted'
          WHEN r.id IS NULL AND (item.come_across OR arrival.read) THEN 'skipped'
          WHEN r.id IS NULL THEN 'waiting'
          WHEN r.status IN ('queued', 'running') THEN 'working'
          WHEN r.status IN ('failed', 'interrupted') THEN 'failed'
          WHEN jsonb_array_length(coalesce(r.result->'actions', '[]'::jsonb)) > 0 THEN 'drafted'
          ELSE 'skipped'
        END AS outcome
      FROM item
      LEFT JOIN simulation_runs r ON r.agent_id = ${agentId} AND r.id = item.run_id
      LEFT JOIN LATERAL (
        SELECT b.delivered_seq IS NOT NULL AS read FROM session_inbox b
        WHERE b.session_id = (SELECT id FROM mission) AND b.key = item.inbox_key
      ) arrival ON true
      LEFT JOIN intent ON intent.item_id = item.id
      -- What it read in its timeline, or reposts of its own posts, belong to no routine here.
      WHERE item.routine IS NOT NULL
        AND (NOT coalesce(item.come_across, false) OR item.searched OR intent.total > 0)
    ), ranked AS (
      SELECT judged.*,
        row_number() OVER (PARTITION BY routine
          ORDER BY outcome <> 'review', coalesce(refused, false), outcome = 'skipped', at DESC, id) AS place,
        count(*) OVER week AS found,
        count(*) FILTER (WHERE seen) OVER week AS read,
        count(*) FILTER (WHERE seen
          AND outcome NOT IN ('skipped', 'working', 'waiting')
          AND (outcome <> 'failed' OR draft IS NOT NULL)) OVER week AS chosen,
        count(*) FILTER (WHERE outcome = 'sent') OVER week AS sent,
        count(*) FILTER (WHERE refused) OVER week AS filtered
      FROM judged WINDOW week AS (PARTITION BY routine)
    )
    SELECT routine, id, at, author, body, known_run AS run_id, outcome,
      left(reason, 500) AS reason, left(draft, 1000) AS draft,
      found::int, read::int, chosen::int, sent::int, filtered::int
    FROM ranked WHERE place <= 8 ORDER BY routine, place`;
  const rows = await db().transaction(async (tx) => {
    // PostgreSQL overestimates the joins above and would compile for seconds what runs in a moment.
    await tx.execute(sql`SET LOCAL jit = off`);
    return await tx.execute<{
      routine: string;
      id: string;
      at: string;
      author: string | null;
      body: string | null;
      run_id: string | null;
      outcome: Outcome;
      reason: string | null;
      draft: string | null;
      found: number;
      read: number;
      chosen: number;
      sent: number;
      filtered: number;
    }>(query);
  });
  return new Map<string, RoutineWeek>(
    [...Map.groupBy(rows, (row) => row.routine)].map(([routineId, items]) => [
      routineId,
      {
        found: items[0].found,
        read: items[0].read,
        chosen: items[0].chosen,
        sent: items[0].sent,
        filtered: items[0].filtered,
        recent: items
          .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at))
          .map((row) => ({
            id: row.id,
            at: new Date(row.at),
            author: row.author,
            text: row.body,
            runId: row.run_id,
            outcome: row.outcome,
            reason: row.reason,
            draft: row.draft,
          })),
      },
    ]),
  );
}

function deliveryText(action: string, person: string | null) {
  if (action === 'x.post') return 'Publishes a post';
  if (action === 'x.follow') return `Follows ${person ?? 'someone'}`;
  if (action === 'x.unfollow') return `Stops following ${person ?? 'someone'}`;
  return `Answers ${person ?? 'a message'}`;
}

/**
 * Answers and posts that were decided on and wait for a delay, quiet hours or a daily limit, of
 * one agent or of all that are working. While sending is paused, none has a time.
 */
async function delayedDeliveries(agentId?: string) {
  const rows = await db().execute<{
    id: string;
    agent_id: string;
    agent: string;
    lifecycle: string;
    action: string;
    routine: string;
    at: string;
    person: string | null;
  }>(sql`
    SELECT o.id, j.available_at AS at, o.agent_id, a.name AS agent, a.lifecycle,
      o.action_type AS action,
      CASE o.action_type
        WHEN 'x.post' THEN 'x.publication'
        WHEN 'x.follow' THEN 'x.following'
        WHEN 'x.unfollow' THEN 'x.following'
        WHEN 'x_dm.reply' THEN 'x_dm.inbox'
        WHEN 'email.send' THEN 'email.inbox'
        ELSE CASE WHEN e.payload->>'kind' IN ('mention', 'own-post-reply', 'own-post-quote')
          THEN 'x.public-replies' ELSE 'x.discovery' END
      END AS routine,
      coalesce('@' || e.author_username, '@' || t.peer_handle, m.sender,
        '@' || (i.payload->>'username')) AS person
    FROM outbound_actions o
    JOIN agents a ON a.id = o.agent_id
    JOIN action_intents i ON i.id = o.intent_id
    JOIN jobs j ON j.id = o.job_id
    LEFT JOIN source_events e ON o.action_type = 'x.reply' AND e.agent_id = o.agent_id
      AND e.provider = 'x' AND e.provider_event_id = i.payload->>'postId'
    LEFT JOIN x_dm_messages d ON d.intent_id = i.id
    LEFT JOIN x_dm_threads t ON t.id = d.thread_id
    LEFT JOIN email_messages m ON m.id::text = i.payload->>'emailMessageId'
    WHERE ${agentId ? sql`o.agent_id = ${agentId}` : sql`a.lifecycle IN ('live', 'shadow')`}
      AND o.status = 'queued' AND j.available_at > now()
      AND NOT (SELECT paused FROM controls WHERE id = 1) AND a.lifecycle <> 'paused'
      AND o.action_type IN ('x.post', 'x.reply', 'x.follow', 'x.unfollow', 'x_dm.reply', 'email.send')
    ORDER BY j.available_at LIMIT 6`);
  return [...rows].map(({ agent_id, action, person, ...row }) => ({
    ...row,
    agentId: agent_id,
    at: new Date(row.at),
    text: deliveryText(action, person),
  }));
}

/** Everything the console shows about an agent's routines apart from their settings. */
export async function getRoutineBoard(agentId: string, now: Date) {
  await requireAdmin();
  const [mission, schedules, weeks, published, delayed, [following]] = await Promise.all([
    getMission(agentId),
    listSchedules(db(), agentId),
    routineWeeks(agentId, new Date(now.getTime() - 7 * 86_400_000)),
    publishingHistory(agentId, 12),
    delayedDeliveries(agentId),
    db().execute<{ at: string | null }>(
      sql`SELECT max(synced_at) AS at FROM x_following_sync WHERE agent_id = ${agentId}`,
    ),
  ]);
  return {
    mission,
    schedules,
    weeks,
    published,
    delayed,
    followingCheckedAt: following?.at ? new Date(following.at) : null,
  };
}
export type RoutineBoard = Awaited<ReturnType<typeof getRoutineBoard>>;

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The next reminders, wake-ups and waiting sends of every agent that is working. */
export async function getComingUp() {
  await requireAdmin();
  const [rows, delayed] = await Promise.all([
    db().execute<{
      id: string;
      agent_id: string;
      agent: string;
      lifecycle: string;
      kind: 'schedule' | 'wake';
      at: string;
      text: string | null;
    }>(sql`
    SELECT coming.*, a.name AS agent, a.lifecycle FROM (
      SELECT id, agent_id, 'schedule' AS kind, next_at AS at, left(text, 300) AS text
      FROM agent_schedules
      UNION ALL
      SELECT id, agent_id, 'wake', wake_at, left(wake_reason, 300)
      FROM agent_sessions
      WHERE kind = 'mission' AND status = 'sleeping' AND wake_at IS NOT NULL
    ) coming JOIN agents a ON a.id = coming.agent_id
    WHERE a.lifecycle IN ('live', 'shadow')
    ORDER BY coming.at, coming.id LIMIT 6`),
    delayedDeliveries(),
  ]);
  return [
    ...[...rows].map((row) => ({
      id: row.id,
      agentId: row.agent_id,
      agent: row.agent,
      practising: row.lifecycle !== 'live',
      at: new Date(row.at),
      text: sentence(plainTextSnippet(row.text ?? '', 120)) || 'Looks at its work again',
      href: agentLinks.today(row.agent_id, row.kind === 'schedule' ? 'reminders' : undefined),
    })),
    ...delayed.map(({ id, agent, lifecycle, at, text, agentId, routine }) => ({
      id,
      agentId,
      agent,
      practising: lifecycle !== 'live',
      at,
      text,
      href: agentLinks.ability(agentId, routine),
    })),
  ]
    .toSorted((a, b) => a.at.getTime() - b.at.getTime())
    .slice(0, 6);
}
