import 'server-only';

import { sql } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import type { Outcome } from '@/lib/routine-plan';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import { publishingHistory } from '@/lib/runtime/routines/history';
import { X_PUBLISH_ROUTINE } from '@/lib/runtime/routines/settings';
import type { SimulationResult } from '@/lib/runtime/simulation';
import { DM_POLL } from '@/lib/runtime/x/dm/input';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import {
  X_DISCOVERY_POLL_JOB,
  X_MENTIONS_JOB,
  X_OWN_REPLIES_JOB,
  X_PUBLICATION_JOB,
} from '@/lib/runtime/x/types';

/** The recurring jobs behind each routine. */
export const routineJobs = {
  'x.publication': [X_PUBLICATION_JOB],
  'x.discovery': [X_DISCOVERY_POLL_JOB],
  'x.public-replies': [X_MENTIONS_JOB, X_OWN_REPLIES_JOB],
  'x_dm.inbox': [DM_POLL],
  'x.following': ['x.following.review', 'x.followers.discover'],
} as const;

const jobRoutines = new Map<string, string>(
  Object.entries(routineJobs).flatMap(([routineId, types]) =>
    types.map((type) => [type, routineId] as const),
  ),
);
// Its own posts are looked at every minute, which says nothing about what comes next.
const plannedTypes = sql.join(
  [...jobRoutines.keys()].filter((type) => type !== X_OWN_REPLIES_JOB).map((type) => sql`${type}`),
  sql`, `,
);

interface PlannedRun {
  jobId: string;
  routineId: string;
  at: Date;
  /** Being carried out at this moment. */
  running: boolean;
  /** A single time the agent chose itself, next to the recurring ones. */
  oneOff: boolean;
}

function plannedRun(row: {
  id: string;
  type: string;
  at: string;
  status: string;
  one_off: boolean | null;
}): PlannedRun {
  return {
    jobId: row.id,
    routineId: jobRoutines.get(row.type) ?? row.type,
    at: new Date(row.at),
    running: row.status === 'claimed',
    oneOff: row.one_off === true,
  };
}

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
  const rows = await db().execute<{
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
  }>(sql`
    WITH item AS (
      SELECT CASE coalesce(e.payload->>'kind', '')
          WHEN '' THEN 'x.discovery'
          WHEN 'publication' THEN 'x.publication'
          WHEN 'following' THEN 'x.following'
          WHEN 'mention' THEN 'x.public-replies'
          WHEN 'own-post-reply' THEN 'x.public-replies'
          WHEN 'own-post-quote' THEN 'x.public-replies' END AS routine,
        e.id, e.ingested_at AS at, CASE WHEN e.payload->>'kind' IN ('publication', 'following') THEN NULL
          ELSE '@' || e.author_username END AS author,
        CASE WHEN e.payload->>'kind' IN ('publication', 'following') THEN NULL
          ELSE left(e.text, 500) END AS body,
        e.run_id, e.admission_status = 'rejected' AS refused, e.admission_reason AS refusal
      FROM source_events e
      WHERE e.agent_id = ${agentId} AND e.provider = 'x' AND e.ingested_at > ${from}
      UNION ALL
      SELECT 'x_dm.inbox', m.id, coalesce(m.ingested_at, m.occurred_at), '@' || t.peer_handle,
        left(m.body, 500), m.id, false, NULL
      FROM x_dm_messages m JOIN x_dm_threads t ON t.id = m.thread_id
      WHERE m.agent_id = ${agentId} AND m.sender_id = t.peer_id AND m.occurred_at > ${from}
      UNION ALL
      SELECT 'email.inbox', e.id, e.received_at, e.sender, left(e.subject, 500), e.run_id,
        e.skip_reason IS NOT NULL, e.skip_reason
      FROM email_messages e WHERE e.agent_id = ${agentId} AND e.received_at > ${from}
    ), judged AS (
      SELECT item.*, r.id AS known_run,
        coalesce(item.refusal, r.result->'steps'->-1->'decision'->>'reason') AS reason,
        coalesce(intent.draft, r.result->'actions'->0->>'draft') AS draft,
        CASE
          WHEN coalesce(item.refused, false) THEN 'skipped'
          WHEN intent.sent > 0 THEN 'sent'
          WHEN intent.pending > 0 THEN 'review'
          WHEN intent.leaving > 0 THEN 'sending'
          WHEN r.id IS NULL THEN 'waiting'
          WHEN r.status IN ('queued', 'running') THEN 'working'
          WHEN r.status IN ('failed', 'interrupted') OR intent.failed > 0 THEN 'failed'
          WHEN intent.rejected > 0 THEN 'rejected'
          WHEN jsonb_array_length(coalesce(r.result->'actions', '[]'::jsonb)) > 0 THEN 'drafted'
          ELSE 'skipped'
        END AS outcome
      FROM item
      LEFT JOIN simulation_runs r ON r.agent_id = ${agentId} AND r.id = item.run_id
      LEFT JOIN LATERAL (
        SELECT
          count(*) FILTER (WHERE o.status = 'sent') AS sent,
          count(*) FILTER (WHERE o.status IN ('queued', 'sending')) AS leaving,
          count(*) FILTER (WHERE o.status IN ('failed', 'blocked')) AS failed,
          count(*) FILTER (WHERE i.review_status = 'pending') AS pending,
          count(*) FILTER (WHERE i.review_status = 'rejected') AS rejected,
          (array_agg(coalesce(o.body, i.payload->>'draft',
            CASE i.action_type WHEN 'x.follow' THEN 'Follow @' WHEN 'x.unfollow' THEN 'Unfollow @' END
              || (i.payload->>'username')) ORDER BY i.created_at))[1] AS draft
        FROM action_intents i LEFT JOIN outbound_actions o ON o.intent_id = i.id
        WHERE i.agent_id = ${agentId} AND i.run_id = r.id
          AND i.action_type IN (${sql.join(
            actions.map((action) => sql`${action}`),
            sql`, `,
          )})
      ) intent ON true
      -- What it read in its timeline, or reposts of its own posts, belong to no routine here.
      WHERE item.routine IS NOT NULL
    ), ranked AS (
      SELECT judged.*,
        row_number() OVER (PARTITION BY routine
          ORDER BY outcome <> 'review', coalesce(refused, false), at DESC, id) AS place,
        count(*) OVER week AS found,
        count(known_run) OVER week AS read,
        count(*) FILTER (WHERE known_run IS NOT NULL
          AND outcome NOT IN ('skipped', 'working', 'waiting')
          AND (outcome <> 'failed' OR draft IS NOT NULL)) OVER week AS chosen,
        count(*) FILTER (WHERE outcome = 'sent') OVER week AS sent,
        count(*) FILTER (WHERE refused) OVER week AS filtered
      FROM judged WINDOW week AS (PARTITION BY routine)
    )
    SELECT routine, id, at, author, body, known_run AS run_id, outcome,
      left(reason, 500) AS reason, left(draft, 1000) AS draft,
      found::int, read::int, chosen::int, sent::int, filtered::int
    FROM ranked WHERE place <= 8 ORDER BY routine, place`);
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

/** Everything the console shows about an agent's routines apart from their settings. */
export async function getRoutineBoard(agentId: string, now: Date) {
  await requireAdmin();
  const [planned, weeks, published, [last], [feed], delayed] = await Promise.all([
    db().execute<Parameters<typeof plannedRun>[0]>(sql`
      SELECT id, type, available_at AS at, status, (payload->>'oneOff')::boolean AS one_off
      FROM jobs WHERE status IN ('pending', 'claimed') AND payload->>'agentId' = ${agentId}
        AND type IN (${plannedTypes})
      ORDER BY available_at, id`),
    routineWeeks(agentId, new Date(now.getTime() - 7 * 86_400_000)),
    publishingHistory(agentId, { limit: 12, sentOnly: true }),
    db().execute<{
      searched_at: string | null;
      search_status: string | null;
      search_error: string | null;
      followed_at: string | null;
    }>(sql`
      SELECT (SELECT last_polled_at FROM discovery_cursors
          WHERE agent_id = ${agentId} AND provider = 'x') AS searched_at,
        (SELECT last_status FROM discovery_cursors
          WHERE agent_id = ${agentId} AND provider = 'x') AS search_status,
        (SELECT last_error FROM discovery_cursors
          WHERE agent_id = ${agentId} AND provider = 'x') AS search_error,
        (SELECT max(synced_at) FROM x_following_sync WHERE agent_id = ${agentId}) AS followed_at`),
    db().execute<{
      id: string;
      at: string;
      posts: NonNullable<SimulationResult['publishingFeed']>;
    }>(sql`
      SELECT id, created_at AS at, result->'publishingFeed' AS posts FROM simulation_runs
      WHERE agent_id = ${agentId} AND tool_flow = 'publication'
        AND jsonb_array_length(coalesce(result->'publishingFeed', '[]'::jsonb)) > 0
      ORDER BY created_at DESC LIMIT 1`),
    db().execute<{ id: string; routine: string; at: string; author: string | null }>(sql`
      SELECT p.source_id AS id, p.routine_id AS routine, p.eligible_at AS at,
        coalesce('@' || e.author_username, '@' || t.peer_handle, m.sender) AS author
      FROM routine_responses p
      LEFT JOIN source_events e ON e.id = p.source_id
      LEFT JOIN x_dm_messages d ON d.id = p.source_id
      LEFT JOIN x_dm_threads t ON t.id = d.thread_id
      LEFT JOIN email_messages m ON m.id = p.source_id
      WHERE p.agent_id = ${agentId} AND p.sent_at IS NULL AND p.superseded_at IS NULL
        AND p.eligible_at > now()
      ORDER BY p.eligible_at LIMIT 6`),
  ]);
  return {
    planned: [...planned].map(plannedRun),
    weeks,
    published: published.actions,
    /** Answers that wait for people to finish writing. */
    delayed: [...delayed].map((row) => ({ ...row, at: new Date(row.at) })),
    search: {
      at: last?.searched_at ? new Date(last.searched_at) : null,
      status: last?.search_status ?? null,
      error: last?.search_error ?? null,
    },
    /** The home timeline as it was read before the latest post. */
    feed: feed ? { runId: feed.id, at: new Date(feed.at), posts: feed.posts.slice(0, 8) } : null,
    followingCheckedAt: last?.followed_at ? new Date(last.followed_at) : null,
  };
}
export type RoutineBoard = Awaited<ReturnType<typeof getRoutineBoard>>;

/** The next posts and follow-ups of every agent that is working. */
export async function getComingUp() {
  await requireAdmin();
  const rows = await db().execute<{
    id: string;
    agent_id: string;
    agent: string;
    lifecycle: string;
    kind: 'post' | 'follow-up';
    at: string;
    subject: string | null;
  }>(sql`
    SELECT coming.*, a.name AS agent, a.lifecycle FROM (
      SELECT j.id, (j.payload->>'agentId')::uuid AS agent_id, 'post' AS kind, j.available_at AS at,
        NULL::text AS subject
      FROM jobs j WHERE j.type = ${X_PUBLICATION_JOB} AND j.status = 'pending'
      UNION ALL
      SELECT f.id, f.agent_id, 'follow-up', f.due_at, f.subject
      FROM follow_ups f WHERE f.status = 'scheduled'
    ) coming JOIN agents a ON a.id = coming.agent_id
    WHERE a.lifecycle IN ('live', 'shadow')
    ORDER BY coming.at, coming.id LIMIT 6`);
  return [...rows].map((row) => ({
    id: row.id,
    agentId: row.agent_id,
    agent: row.agent,
    practising: row.lifecycle !== 'live',
    at: new Date(row.at),
    text: row.kind === 'post' ? 'Writes a post' : (row.subject ?? 'Follow-up'),
    href:
      row.kind === 'post'
        ? `/agents/${row.agent_id}?tab=routines&routine=${X_PUBLISH_ROUTINE}`
        : `/agents/${row.agent_id}?tab=follow-ups`,
  }));
}
