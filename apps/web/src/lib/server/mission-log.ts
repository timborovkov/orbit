import 'server-only';

import { and, asc, desc, eq, inArray, isNull, lt } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import {
  agentSessions,
  sessionEntries,
  type SessionEventSource,
  sessionInbox,
  sessionToolCalls,
} from '@/lib/schema';

export interface LogEvent {
  id: string;
  at: string;
  source: SessionEventSource;
  type: string;
  body: string;
}
export interface LogCall {
  position: number;
  tool: string;
  input: string;
  status: 'pending' | 'started' | 'done';
  result: string | null;
  failed: boolean;
}
export type LogEntry = { seq: number; at: string } & (
  { kind: 'events'; events: LogEvent[] } | { kind: 'assistant'; text: string; calls: LogCall[] }
);

const PAGE = 40;
const MAX_TEXT = 8000;

function readable(value: unknown) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

function written(content: unknown) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap((part: { type?: string; text?: string }) =>
      part.type === 'text' && part.text ? [part.text] : [],
    )
    .join('\n\n');
}

const event = (row: typeof sessionInbox.$inferSelect): LogEvent => ({
  id: row.id,
  at: row.createdAt.toISOString(),
  source: row.source,
  type: row.type,
  body: readable(row.body),
});

/** The newest part of what the agent's mission did, or the part before an entry. */
export async function getMissionLog(agentId: string, before?: number) {
  await requireAdmin();
  const [mission] = await db()
    .select({ id: agentSessions.id })
    .from(agentSessions)
    .where(and(eq(agentSessions.agentId, agentId), eq(agentSessions.kind, 'mission')));
  if (!mission) return null;
  const rows = await db()
    .select()
    .from(sessionEntries)
    .where(
      and(
        eq(sessionEntries.sessionId, mission.id),
        // Results are shown with the calls they answer.
        inArray(sessionEntries.kind, ['events', 'assistant']),
        before ? lt(sessionEntries.seq, before) : undefined,
      ),
    )
    .orderBy(desc(sessionEntries.seq))
    .limit(PAGE + 1);
  const page = rows.slice(0, PAGE).reverse();
  const seqs = page.map(({ seq }) => seq);
  const [events, calls, waiting] = await Promise.all([
    db()
      .select()
      .from(sessionInbox)
      .where(and(eq(sessionInbox.sessionId, mission.id), inArray(sessionInbox.deliveredSeq, seqs)))
      .orderBy(asc(sessionInbox.createdAt), asc(sessionInbox.id)),
    db()
      .select()
      .from(sessionToolCalls)
      .where(and(eq(sessionToolCalls.sessionId, mission.id), inArray(sessionToolCalls.seq, seqs)))
      .orderBy(asc(sessionToolCalls.position)),
    before
      ? []
      : db()
          .select()
          .from(sessionInbox)
          .where(and(eq(sessionInbox.sessionId, mission.id), isNull(sessionInbox.deliveredSeq)))
          .orderBy(asc(sessionInbox.createdAt), asc(sessionInbox.id))
          .limit(20),
  ]);
  return {
    entries: page.map(({ seq, kind, message, createdAt }): LogEntry => {
      const at = createdAt.toISOString();
      if (kind === 'events') {
        const read = events.filter((row) => row.deliveredSeq === seq).map(event);
        // Waking up on a timer puts nothing in the inbox.
        const timer: LogEvent = {
          id: String(seq),
          at,
          source: 'orbit',
          type: 'wake',
          body: readable(message.content),
        };
        return { seq, at, kind, events: read.length ? read : [timer] };
      }
      return {
        seq,
        at,
        kind: 'assistant',
        text: written(message.content),
        calls: calls
          .filter((call) => call.seq === seq)
          .map(({ position, tool, input, status, output }) => {
            const result = (output as { result?: unknown } | null)?.result;
            return {
              position,
              tool,
              status,
              input: readable(input),
              result: status === 'done' ? readable(result ?? null) : null,
              failed: Boolean(result && typeof result === 'object' && 'error' in result),
            };
          }),
      };
    }),
    waiting: waiting.map(event),
    /** Where the next older part begins, when there is one. */
    earlier: rows.length > PAGE ? seqs[0] : null,
    before,
  };
}
export type MissionLogPage = NonNullable<Awaited<ReturnType<typeof getMissionLog>>>;
