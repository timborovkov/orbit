import 'server-only';
import { and, asc, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import { ownResults } from '@/lib/activity-feed';
import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { type ReadableEvent, readableEvent } from '@/lib/readable-event';
import { type ChatConfigReview, reviewableChatConfig } from '@/lib/runtime/chat-config-proposal';
import {
  actionIntents,
  agentSessions,
  configurationProposals,
  configurations,
  outboundActions,
  sessionEntries,
  type SessionEventSource,
  sessionInbox,
  type SessionKind,
  type SessionStatus,
  sessionToolCalls,
} from '@/lib/schema';

/*
 * What a page may show of a session. Everything is plain data, so a Server Component and a
 * polling client read the same shape. Texts can come from anyone: render them as text.
 */

export interface SessionLogEvent extends ReadableEvent {
  id: string;
  at: string;
  source: SessionEventSource;
  type: string;
}

export interface SessionLogAction {
  id: string;
  type: string;
  recipients: string[];
  /** Exactly what would go out, or went out. */
  payload: Record<string, unknown>;
  decision: string;
  reasons: string[];
  review: 'pending' | 'approved' | 'rejected' | null;
  delivery: string | null;
  deliveryReason: string | null;
  /** The id of the message or post where it went. */
  deliveredId: string | null;
}

export interface SessionLogSource {
  title: string;
  url: string | null;
}

export interface SessionLogCall {
  position: number;
  tool: string;
  input: string;
  status: 'pending' | 'started' | 'done';
  result: string | null;
  failed: boolean;
  /** The documents and pages the result came from. */
  sources: SessionLogSource[];
  action: SessionLogAction | null;
}

export interface SessionLogProposal {
  id: string;
  /** The version the change was written for. */
  version: number;
  changes: { field: string; label: string; before: string; after: string }[];
  review: ChatConfigReview | null;
}

export type SessionLogEntry = { seq: number; at: string } & (
  | { kind: 'events'; events: SessionLogEvent[] }
  | {
      kind: 'assistant';
      version: number | null;
      text: string;
      calls: SessionLogCall[];
      proposals: SessionLogProposal[];
    }
);

export interface SessionView {
  id: string;
  agentId: string;
  kind: SessionKind;
  status: SessionStatus;
  version: number;
  objective: string;
  plan: string;
  notes: string;
  report: string | null;
  wakeAt: string | null;
  wakeReason: string | null;
  lastError: string | null;
  spendMicros: number;
  /** What the model is writing now. */
  preview: string;
  /** Arrived, and not read by the agent yet. */
  waiting: SessionLogEvent[];
  entries: SessionLogEntry[];
  /** Whether the log goes further back than `entries`. */
  hasEarlier: boolean;
  tasks: { id: string; status: SessionStatus; objective: string; report: string | null }[];
}

const PAGE = 60;
const MAX_TEXT = 8000;
const parents = alias(agentSessions, 'parent_session');

function readable(value: unknown) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

const sourceList = z.array(
  z.object({
    title: z.string(),
    section: z.string().optional(),
    page: z.number().optional(),
    url: z.string().optional(),
  }),
);

/** Titles come from documents and pages, and only a web address may become a link. */
function sourcesOf(tool: string, result: unknown): SessionLogSource[] {
  if (!['search_knowledge', 'web_search', 'web_read'].includes(tool)) return [];
  const found = sourceList.safeParse(
    (result as { untrustedResults?: unknown } | null)?.untrustedResults,
  );
  if (!found.success) return [];
  const sources = found.data.map(({ title, section, page, url }) => ({
    title: [title || url, section, page && `page ${page}`].filter(Boolean).join(' · '),
    url: url && /^https?:\/\//i.test(url) ? url : null,
  }));
  return [...new Map(sources.map((source) => [source.url ?? source.title, source])).values()];
}

function assistantText(content: unknown) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap((part: { type?: string; text?: string }) =>
      part.type === 'text' && part.text ? [part.text] : [],
    )
    .join('\n\n');
}

/** An administrator's chat, with whatever it delegated, is visible to that administrator only. */
async function visibleSession(sessionId: string) {
  const actor = await requireAdmin();
  const [row] = await db()
    .select({
      session: agentSessions,
      version: configurations.version,
      purpose: sql<SessionKind>`coalesce(${parents.kind}, ${agentSessions.kind})`,
    })
    .from(agentSessions)
    .innerJoin(configurations, eq(configurations.id, agentSessions.configurationId))
    .leftJoin(parents, eq(parents.id, agentSessions.parentId))
    .where(eq(agentSessions.id, sessionId));
  if (!row || (row.purpose === 'admin_chat' && row.session.actor !== actor)) return null;
  return row;
}

interface LogPage {
  /** Only the entries from this number on, for a page that already holds the earlier ones. */
  from?: number;
  /** Only the entries before this number, to page back. */
  before?: number;
  /** Only what others wrote and what the agent answered. */
  conversations?: boolean;
}

const isConversation = sql`(
  EXISTS (SELECT 1 FROM session_inbox i WHERE i.session_id = ${sessionEntries.sessionId}
    AND i.delivered_seq = ${sessionEntries.seq}
    AND ((i.source = 'external' AND i.type NOT IN ${ownResults}) OR (i.source = 'administrator' AND i.type = 'message')))
  OR EXISTS (SELECT 1 FROM session_tool_calls c WHERE c.session_id = ${sessionEntries.sessionId}
    AND c.seq = ${sessionEntries.seq} AND c.tool IN ('x_reply', 'x_dm_reply', 'reply_to_email')))`;

async function readEntries(sessionId: string, page: LogPage) {
  const rows = await db()
    .select({ entry: sessionEntries, version: configurations.version })
    .from(sessionEntries)
    .leftJoin(configurations, eq(configurations.id, sessionEntries.configurationId))
    .where(
      and(
        eq(sessionEntries.sessionId, sessionId),
        // Results are shown with the calls they answer.
        inArray(sessionEntries.kind, ['events', 'assistant']),
        page.from ? gte(sessionEntries.seq, page.from) : undefined,
        page.before ? lt(sessionEntries.seq, page.before) : undefined,
        page.conversations ? isConversation : undefined,
      ),
    )
    .orderBy(desc(sessionEntries.seq))
    .limit(PAGE + 1);
  const entries = rows.slice(0, PAGE).reverse();
  const seqs = entries.map(({ entry }) => entry.seq);
  if (!seqs.length) return { entries: [], hasEarlier: false };
  const [events, calls, actions, proposals] = await Promise.all([
    db()
      .select()
      .from(sessionInbox)
      .where(and(eq(sessionInbox.sessionId, sessionId), inArray(sessionInbox.deliveredSeq, seqs)))
      .orderBy(asc(sessionInbox.createdAt), asc(sessionInbox.id)),
    db()
      .select()
      .from(sessionToolCalls)
      .where(and(eq(sessionToolCalls.sessionId, sessionId), inArray(sessionToolCalls.seq, seqs)))
      .orderBy(asc(sessionToolCalls.position)),
    db()
      .select({
        callKey: actionIntents.callKey,
        id: actionIntents.id,
        type: actionIntents.actionType,
        recipients: actionIntents.recipients,
        payload: actionIntents.payload,
        decision: actionIntents.decision,
        reasons: actionIntents.reasons,
        review: actionIntents.reviewStatus,
        delivery: outboundActions.status,
        deliveryReason: outboundActions.reason,
        deliveredId: outboundActions.providerMessageId,
      })
      .from(actionIntents)
      .leftJoin(outboundActions, eq(outboundActions.intentId, actionIntents.id))
      .where(
        and(
          eq(actionIntents.sessionId, sessionId),
          inArray(sql`split_part(${actionIntents.callKey}, ':', 3)`, seqs.map(String)),
        ),
      ),
    db()
      .select({
        proposal: configurationProposals,
        version: configurations.version,
        config: configurations.config,
      })
      .from(configurationProposals)
      .innerJoin(configurations, eq(configurations.id, configurationProposals.baseConfigurationId))
      .where(
        and(
          eq(configurationProposals.sessionId, sessionId),
          inArray(configurationProposals.seq, seqs),
        ),
      )
      .orderBy(asc(configurationProposals.createdAt)),
  ]);
  const actionOf = new Map(actions.map(({ callKey, ...action }) => [callKey, action]));
  return {
    hasEarlier: rows.length > PAGE,
    entries: entries.map(({ entry, version }): SessionLogEntry => {
      const at = entry.createdAt.toISOString();
      if (entry.kind === 'events') {
        const delivered = events.filter((event) => event.deliveredSeq === entry.seq).map(logEvent);
        // Waking up on a timer puts nothing in the inbox.
        const noted = { id: `${entry.seq}`, at, source: 'orbit' as const, type: 'wake' };
        return {
          seq: entry.seq,
          at,
          kind: 'events',
          events: delivered.length
            ? delivered
            : [{ ...noted, body: readable(entry.message.content) }],
        };
      }
      return {
        seq: entry.seq,
        at,
        kind: 'assistant',
        version,
        text: assistantText(entry.message.content),
        calls: calls
          .filter((call) => call.seq === entry.seq)
          .map((call) => {
            const result = (call.output as { result?: unknown } | null)?.result;
            return {
              position: call.position,
              tool: call.tool,
              input: readable(call.input),
              status: call.status,
              result: call.status === 'done' ? readable(result ?? null) : null,
              failed: Boolean(result && typeof result === 'object' && 'error' in result),
              sources: sourcesOf(call.tool, result),
              action: actionOf.get(`session:${sessionId}:${call.seq}:${call.position}`) ?? null,
            };
          }),
        proposals: proposals
          .filter(({ proposal }) => proposal.seq === entry.seq)
          .flatMap(({ proposal, version: base, config }) => {
            const reviewable = reviewableChatConfig(config, proposal.changes);
            return reviewable
              ? [
                  {
                    id: proposal.id,
                    version: base,
                    changes: reviewable.diff,
                    review: proposal.review,
                  },
                ]
              : [];
          }),
      };
    }),
  };
}

function logEvent(event: typeof sessionInbox.$inferSelect): SessionLogEvent {
  return {
    id: event.id,
    at: event.createdAt.toISOString(),
    source: event.source,
    type: event.type,
    ...readableEvent(event),
  };
}

/** One session with its newest entries, or one page of them. */
export async function getSessionView(
  sessionId: string,
  page: LogPage = {},
): Promise<SessionView | null> {
  const found = await visibleSession(sessionId);
  if (!found) return null;
  const { session, version } = found;
  const [log, waiting, tasks] = await Promise.all([
    readEntries(sessionId, page),
    db()
      .select()
      .from(sessionInbox)
      .where(and(eq(sessionInbox.sessionId, sessionId), isNull(sessionInbox.deliveredSeq)))
      .orderBy(asc(sessionInbox.createdAt), asc(sessionInbox.id))
      .limit(20),
    db()
      .select({
        id: agentSessions.id,
        status: agentSessions.status,
        objective: agentSessions.objective,
        report: agentSessions.report,
      })
      .from(agentSessions)
      .where(eq(agentSessions.parentId, sessionId))
      .orderBy(desc(agentSessions.createdAt))
      .limit(20),
  ]);
  return {
    id: session.id,
    agentId: session.agentId,
    kind: session.kind,
    status: session.status,
    version,
    objective: session.objective,
    plan: session.plan,
    notes: session.notes,
    report: session.report,
    wakeAt: session.wakeAt?.toISOString() ?? null,
    wakeReason: session.wakeReason,
    lastError: session.lastError,
    spendMicros: session.spendMicros,
    preview: session.preview,
    waiting: waiting.map(logEvent),
    ...log,
    tasks,
  };
}

/** The agent's one mission session, or null before it has started. */
export async function getMissionView(agentId: string, page: LogPage = {}) {
  await requireAdmin();
  const [mission] = await db()
    .select({ id: agentSessions.id })
    .from(agentSessions)
    .where(and(eq(agentSessions.agentId, agentId), eq(agentSessions.kind, 'mission')));
  return mission ? await getSessionView(mission.id, page) : null;
}

/** The tries of an agent, newest first, each with what it began with. */
export async function listTries(agentId: string) {
  await requireAdmin();
  const rows = await db()
    .select({
      id: agentSessions.id,
      status: agentSessions.status,
      createdAt: agentSessions.createdAt,
      version: configurations.version,
      opening: sql<string | null>`(
        SELECT left(body, 200) FROM session_inbox
        WHERE session_id = ${agentSessions.id} ORDER BY created_at, id LIMIT 1
      )`,
    })
    .from(agentSessions)
    .innerJoin(configurations, eq(configurations.id, agentSessions.configurationId))
    .where(and(eq(agentSessions.agentId, agentId), eq(agentSessions.kind, 'playground')))
    .orderBy(desc(agentSessions.createdAt))
    .limit(30);
  return rows.map(({ createdAt, ...row }) => ({ ...row, createdAt: createdAt.toISOString() }));
}
export type TrySummary = Awaited<ReturnType<typeof listTries>>[number];
