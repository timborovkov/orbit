import { randomUUID } from 'node:crypto';

import type { ModelMessage } from 'ai';
import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';

import { db, type Tx } from '@/lib/db';
import { inOrder } from '@/lib/in-order';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { enqueueJob } from '@/lib/queue/jobs';
import type { JobRecord } from '@/lib/queue/types';
import { activeConfigurationId } from '@/lib/runtime/active-configuration';
import { renderEvent } from '@/lib/runtime/sessions/context';
import { type Session, SESSION_JOB_TYPE, type ToolOutcome } from '@/lib/runtime/sessions/types';
import {
  agents,
  agentSessions,
  jobs,
  sessionEntries,
  type SessionEventSource,
  sessionInbox,
  sessionToolCalls,
} from '@/lib/schema';

/*
 * Lock order is agent, then parent session, then child session. A session's job is only ever
 * created or moved while its row is locked, so it never has two.
 */

const MISSION_RETRY_MS = 60 * 60_000;
/** What one step shows of a full inbox. The rest follows in the next ones. */
const INBOX_EVENTS = 50;
const INBOX_CHARS = 60_000;

/** For a call that a worker never finished. */
export const unknownOutcome = {
  result: {
    status: 'unknown',
    message:
      'This was interrupted and may or may not have taken effect. Check before you try it again.',
  },
};

/** Another worker took the session, or it ended. Whoever sees this has nothing left to do. */
export class SessionLostError extends Error {
  constructor() {
    super('This worker no longer holds the session.');
    this.name = 'SessionLostError';
  }
}

export interface SessionEvent {
  /** Unique per session: posting the same key again does nothing. */
  key: string;
  source: SessionEventSource;
  type: string;
  body: string;
}

/** PostgreSQL JSON cannot hold NUL characters or unpaired surrogates, which providers do return. */
export function storable<T>(value: T): T {
  const json = JSON.stringify(value ?? null, (_key, item: unknown) =>
    typeof item === 'string' ? item.replaceAll('\0', '').toWellFormed() : item,
  );
  return JSON.parse(json) as T;
}

async function lock(tx: Tx, id: string) {
  // Waits for a lifecycle change, which holds the agent while it goes through jobs and sessions.
  await tx.execute(
    sql`SELECT 1 FROM agents WHERE id = (SELECT agent_id FROM agent_sessions WHERE id = ${id}) FOR KEY SHARE`,
  );
  return (await tx.select().from(agentSessions).where(eq(agentSessions.id, id)).for('update')).at(
    0,
  );
}

async function change(tx: Tx, id: string, values: Partial<typeof agentSessions.$inferInsert>) {
  await tx
    .update(agentSessions)
    .set({ ...values, updatedAt: new Date() })
    .where(eq(agentSessions.id, id));
}

async function enqueue(tx: Tx, session: Pick<Session, 'id' | 'agentId'>, at: Date) {
  const job = await enqueueJob(tx, {
    type: SESSION_JOB_TYPE,
    payload: { agentId: session.agentId, sessionId: session.id },
    availableAt: at,
  });
  return job.id;
}

/** Make a sleeping session run now. */
async function wake(tx: Tx, session: Session) {
  const now = new Date();
  const [job] = session.jobId
    ? await tx.select().from(jobs).where(eq(jobs.id, session.jobId)).for('update')
    : [];
  if (job?.status === 'pending')
    await tx.update(jobs).set({ availableAt: now, updatedAt: now }).where(eq(jobs.id, job.id));
  // A claimed job is about to begin and will read the inbox itself.
  const jobId =
    job?.status === 'pending' || job?.status === 'claimed'
      ? job.id
      : await enqueue(tx, session, now);
  await change(tx, session.id, { jobId, wakeAt: now });
}

/** Start a session. Its first event wakes it. */
export async function createSession(
  tx: Tx,
  input: Pick<
    typeof agentSessions.$inferInsert,
    | 'agentId'
    | 'configurationId'
    | 'kind'
    | 'simulated'
    | 'objective'
    | 'actor'
    | 'parentId'
    | 'parentCall'
    | 'summary'
    | 'memorySnapshot'
  >,
) {
  const [session] = await tx
    .insert(agentSessions)
    .values(input)
    .onConflictDoNothing({ target: [agentSessions.parentId, agentSessions.parentCall] })
    .returning();
  if (!session) {
    const [existing] = await tx
      .select({ id: agentSessions.id })
      .from(agentSessions)
      .where(
        and(
          eq(agentSessions.parentId, input.parentId!),
          eq(agentSessions.parentCall, input.parentCall!),
        ),
      );
    return existing.id;
  }
  await change(tx, session.id, { jobId: await enqueue(tx, session, new Date()) });
  return session.id;
}

/**
 * Put something in a session's inbox and wake it. The two commit together, so nothing arrives
 * unnoticed. An awake session reads its inbox before each step and before it sleeps.
 */
export async function postEvent(tx: Tx, sessionId: string, event: SessionEvent) {
  const session = await lock(tx, sessionId);
  // A failed task has already reported, so its parent hears of whatever comes later.
  if (!session || session.status === 'ended' || (session.status === 'failed' && session.parentId))
    return 'ended' as const;
  const [posted] = await tx
    .insert(sessionInbox)
    .values({ sessionId, ...event, body: storable(event.body) })
    .onConflictDoNothing({ target: [sessionInbox.sessionId, sessionInbox.key] })
    .returning({ id: sessionInbox.id });
  if (!posted) return 'duplicate' as const;
  if (session.status === 'failed')
    await change(tx, session.id, {
      status: 'sleeping',
      endedAt: null,
      failures: 0,
      lastError: null,
    });
  // While the model keeps refusing a mission, only its administrator can cut the wait short.
  // Everything else is read once the model answers again.
  const asked = event.source === 'administrator';
  if (asked && session.failures) await change(tx, session.id, { failures: 0 });
  const refused = session.kind === 'mission' && session.failures > 0 && session.wakeAt;
  if (session.status !== 'awake' && (asked || !refused)) await wake(tx, session);
  return 'posted' as const;
}

/**
 * The agent's mission session, started if it has none. The caller may already hold the agent's
 * lock. Null when the agent has no saved configuration to work from.
 */
export async function ensureMission(tx: Tx, agentId: string) {
  await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, agentId)).for('update');
  const [mission] = await tx
    .select({ id: agentSessions.id })
    .from(agentSessions)
    .where(and(eq(agentSessions.agentId, agentId), eq(agentSessions.kind, 'mission')));
  if (mission) return mission.id;
  const configurationId = await activeConfigurationId(tx, agentId);
  if (!configurationId) return null;
  return await createSession(tx, {
    agentId,
    configurationId,
    kind: 'mission',
    simulated: false,
    objective: '',
    actor: 'system:mission',
  });
}

/**
 * Tell the agent that something happened. Connectors call this in the transaction that records
 * the event. A paused agent reads it after it resumes.
 */
export async function postToMission(tx: Tx, agentId: string, event: SessionEvent) {
  const mission = await ensureMission(tx, agentId);
  return mission ? await postEvent(tx, mission, event) : ('ended' as const);
}

/**
 * Tell a session what became of something it started. A delegated task can end before that, and
 * then its parent hears of it.
 */
export async function reportToSession(tx: Tx, sessionId: string, event: SessionEvent) {
  if ((await postEvent(tx, sessionId, event)) !== 'ended') return;
  const [session] = await tx
    .select({ parentId: agentSessions.parentId })
    .from(agentSessions)
    .where(eq(agentSessions.id, sessionId));
  if (session?.parentId) await postEvent(tx, session.parentId, event);
}

/** The agent's mission answers for what a run before sessions left unfinished. */
export async function reportToOwner(
  tx: Tx,
  work: { agentId: string; sessionId: string | null; runId: string | null },
  event: SessionEvent,
) {
  if (work.sessionId) return await reportToSession(tx, work.sessionId, event);
  if (!work.runId) return;
  const [mission] = await tx
    .select({ id: agentSessions.id })
    .from(agentSessions)
    .where(and(eq(agentSessions.agentId, work.agentId), eq(agentSessions.kind, 'mission')));
  if (mission) await postEvent(tx, mission.id, event);
}

/** Tell whoever proposed an action what became of it. */
export async function reportAction(
  tx: Tx,
  intent: {
    id: string;
    agentId: string;
    sessionId: string | null;
    runId: string | null;
    actionType: string;
  },
  outcome: { type: string; text: string },
) {
  await reportToOwner(tx, intent, {
    key: `${outcome.type}:${intent.id}`,
    source: 'orbit',
    type: outcome.type,
    body: `${intent.actionType}, action ${intent.id}. ${outcome.text}`,
  });
}

/** Take the session for this job, or nothing when the job is outdated or the agent is not active. */
export async function takeSession(job: Pick<JobRecord, 'id' | 'payload'>) {
  const { sessionId } = job.payload;
  if (typeof sessionId !== 'string') throw new Error('Session job is missing its session');
  return await db().transaction(async (tx) => {
    const session = await lock(tx, sessionId);
    if (
      !session ||
      session.jobId !== job.id ||
      (session.status !== 'awake' && session.status !== 'sleeping')
    )
      return;
    const [agent] = await tx
      .select({ lifecycle: agents.lifecycle })
      .from(agents)
      .where(eq(agents.id, session.agentId));
    // Left as it is while paused; `reconcileSessions` queues it again after a resume.
    if (!canAcceptBackgroundWork(agent.lifecycle)) return;
    const token = randomUUID();
    // A mission outlives configuration versions and always works from the active one.
    const configurationId =
      session.kind === 'mission' && (await activeConfigurationId(tx, session.agentId));
    await change(tx, session.id, {
      status: 'awake',
      executionToken: token,
      wakeAt: null,
      ...(configurationId && { configurationId }),
    });
    return { sessionId, token, slept: session.status === 'sleeping' };
  });
}

/** Every write a worker makes to a session goes through this check of its token. */
export async function withSession<T>(
  id: string,
  token: string,
  work: (tx: Tx, session: Session) => Promise<T>,
): Promise<T> {
  return await db().transaction(async (tx) => {
    const session = await lock(tx, id);
    if (session?.executionToken !== token || session.status !== 'awake')
      throw new SessionLostError();
    return await work(tx, session);
  });
}

export async function appendEntry(
  tx: Tx,
  session: Session,
  kind: 'events' | 'assistant' | 'tools',
  message: ModelMessage,
) {
  const seq = session.nextSeq;
  await tx.insert(sessionEntries).values({
    sessionId: session.id,
    seq,
    kind,
    message: storable(message),
    configurationId: session.configurationId,
  });
  await change(tx, session.id, { nextSeq: seq + 1 });
  return seq;
}

const waiting = (sessionId: string) =>
  and(eq(sessionInbox.sessionId, sessionId), isNull(sessionInbox.deliveredSeq));

/**
 * Move waiting events into the log. `timer` notes a wake-up that nothing else explains. After a
 * long pause there can be more than a model can read at once, so each step takes the oldest that
 * fit, and the administrator's before all others.
 */
export async function readInbox(id: string, token: string, timer: boolean) {
  await withSession(id, token, async (tx, session) => {
    const oldest = await tx
      .select()
      .from(sessionInbox)
      .where(waiting(id))
      .orderBy(
        sql`${sessionInbox.source} <> 'administrator'`,
        asc(sessionInbox.createdAt),
        asc(sessionInbox.id),
      )
      .limit(INBOX_EVENTS);
    let chars = 0;
    const events = oldest
      .filter(({ body }, index) => (chars += body.length) <= INBOX_CHARS || index === 0)
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    if (!events.length && !timer) return;
    const text = events.length
      ? events.map(renderEvent).join('\n\n')
      : renderEvent({
          source: 'orbit',
          type: 'wake',
          body: `You are awake again as planned. Reason you gave: ${session.wakeReason ?? 'none'}`,
          createdAt: new Date(),
        });
    const seq = await appendEntry(tx, session, 'events', { role: 'user', content: text });
    if (events.length)
      await tx
        .update(sessionInbox)
        .set({ deliveredSeq: seq })
        .where(
          inArray(
            sessionInbox.id,
            events.map((event) => event.id),
          ),
        );
  });
}

export async function loadSession(id: string) {
  const [session] = await db().select().from(agentSessions).where(eq(agentSessions.id, id));
  if (!session) throw new SessionLostError();
  const entries = await db()
    .select()
    .from(sessionEntries)
    .where(and(eq(sessionEntries.sessionId, id), gte(sessionEntries.seq, session.contextFrom)))
    .orderBy(asc(sessionEntries.seq));
  return { session, entries };
}

export interface RequestedCall {
  callId: string;
  tool: string;
  input: unknown;
}

/** Save the model's step with the calls it asked for, before any of them runs. */
export async function recordStep(
  id: string,
  token: string,
  step: { message: ModelMessage | undefined; calls: RequestedCall[]; costMicros: number },
) {
  await withSession(id, token, async (tx, session) => {
    await change(tx, id, {
      failures: 0,
      lastError: null,
      preview: '',
      spendMicros: session.spendMicros + step.costMicros,
    });
    if (!step.message) return;
    const seq = await appendEntry(tx, session, 'assistant', step.message);
    if (step.calls.length)
      await tx.insert(sessionToolCalls).values(
        step.calls.map((call, position) => ({
          sessionId: id,
          seq,
          position,
          callId: call.callId,
          tool: call.tool,
          input: storable(call.input),
        })),
      );
  });
}

export async function recordSummary(
  id: string,
  token: string,
  value: { summary: string; contextFrom: number; costMicros: number },
) {
  await withSession(id, token, (tx, session) =>
    change(tx, id, {
      summary: storable(value.summary),
      contextFrom: value.contextFrom,
      spendMicros: session.spendMicros + value.costMicros,
    }),
  );
}

/** Count a model call that a tool made towards what the session has cost. */
export async function addSpend(tx: Tx, session: Session, costMicros: number) {
  await change(tx, session.id, { spendMicros: session.spendMicros + costMicros });
}

export async function callsOf(sessionId: string, seq: number) {
  return await db()
    .select()
    .from(sessionToolCalls)
    .where(and(eq(sessionToolCalls.sessionId, sessionId), eq(sessionToolCalls.seq, seq)))
    .orderBy(asc(sessionToolCalls.position));
}
export type StoredCall = Awaited<ReturnType<typeof callsOf>>[number];

export async function markCall(
  token: string,
  call: StoredCall,
  change: { status: 'started' } | { status: 'done'; output: ToolOutcome },
) {
  await withSession(call.sessionId, token, async (tx) => {
    await tx
      .update(sessionToolCalls)
      .set(change)
      .where(
        and(
          eq(sessionToolCalls.sessionId, call.sessionId),
          eq(sessionToolCalls.seq, call.seq),
          eq(sessionToolCalls.position, call.position),
        ),
      );
  });
}

/** Stop until `at`, or until something arrives. Returns false when something already has. */
export async function sleepSession(
  id: string,
  token: string,
  options: {
    at?: Date;
    reason: string;
    error?: string;
    failures?: number;
    /** Waiting events cannot help while the budget or the model is unavailable. */
    unavailable?: boolean;
  },
) {
  return await withSession(id, token, async (tx, session) => {
    if (!options.unavailable) {
      const [unread] = await tx
        .select({ id: sessionInbox.id })
        .from(sessionInbox)
        .where(waiting(id))
        .limit(1);
      if (unread) return false;
    }
    await change(tx, id, {
      status: 'sleeping',
      executionToken: null,
      wakeAt: options.at ?? null,
      wakeReason: storable(options.reason),
      jobId: options.at ? await enqueue(tx, session, options.at) : null,
      lastError: options.error ?? null,
      failures: options.failures ?? 0,
      preview: '',
    });
    return true;
  });
}

/** Give other agents a turn on the worker, then continue. */
export async function yieldSession(id: string, token: string) {
  await withSession(id, token, async (tx, session) =>
    change(tx, id, { executionToken: null, jobId: await enqueue(tx, session, new Date()) }),
  );
}

/** Show whoever is watching what the model has written so far. */
export async function savePreview(id: string, token: string, text: string) {
  await db()
    .update(agentSessions)
    .set({ preview: storable(text.slice(0, 16_000)) })
    .where(and(eq(agentSessions.id, id), eq(agentSessions.executionToken, token)));
}

/** Let go without a new job. `reconcileSessions` continues it when the agent is active. */
export async function releaseSession(id: string, token: string) {
  await db()
    .update(agentSessions)
    .set({ executionToken: null, preview: '', updatedAt: new Date() })
    .where(and(eq(agentSessions.id, id), eq(agentSessions.executionToken, token)));
}

/**
 * End a session with its report, or with the error that stopped it, and tell its parent.
 * A worker proves that it holds the session with its token. The queue, which gives up on a job
 * without one, names that job: the session may have moved on to another since.
 */
export async function closeSession(
  id: string,
  outcome: { report: string } | { error: string },
  holder: string | { jobId: string },
) {
  await db().transaction(async (tx) => {
    const [known] = await tx
      .select({ parentId: agentSessions.parentId })
      .from(agentSessions)
      .where(eq(agentSessions.id, id));
    if (known?.parentId) await lock(tx, known.parentId);
    const session = await lock(tx, id);
    if (typeof holder === 'string') {
      if (session?.executionToken !== holder) throw new SessionLostError();
    } else if (session?.jobId !== holder.jobId) return;
    if (!session || session.status === 'ended' || session.status === 'failed') return;
    // The queue tried these again and again. Left open, they would stop the session for good.
    if (typeof holder !== 'string')
      await tx
        .update(sessionToolCalls)
        .set({ status: 'done', output: unknownOutcome })
        .where(and(eq(sessionToolCalls.sessionId, id), ne(sessionToolCalls.status, 'done')));
    if (session.kind === 'mission') {
      // The mission goes on. Whatever is wrong needs time or an administrator.
      const at = new Date(Date.now() + MISSION_RETRY_MS);
      await change(tx, id, {
        status: 'sleeping',
        executionToken: null,
        wakeAt: at,
        wakeReason: 'Trying again after an error.',
        jobId: await enqueue(tx, session, at),
        lastError: 'error' in outcome ? storable(outcome.error) : null,
      });
      return;
    }
    const ended = {
      endedAt: new Date(),
      executionToken: null,
      wakeAt: null,
      jobId: null,
      preview: '',
    };
    const failed = 'error' in outcome;
    await change(tx, id, {
      ...ended,
      status: failed ? 'failed' : 'ended',
      ...(failed
        ? { lastError: storable(outcome.error) }
        : { report: storable(outcome.report), lastError: null }),
    });
    await tx
      .update(agentSessions)
      .set({ ...ended, status: 'ended', lastError: 'The session that started this one ended.' })
      .where(
        and(eq(agentSessions.parentId, id), inArray(agentSessions.status, ['awake', 'sleeping'])),
      );
    if (session.parentId)
      await postEvent(tx, session.parentId, {
        key: `child:${id}`,
        // A report can repeat what the child read outside Orbit.
        source: 'external',
        type: failed ? 'delegate.failed' : 'delegate.finished',
        body: `Task: ${session.objective}\n\n${failed ? `Failed: ${outcome.error}` : `Report: ${outcome.report}`}`,
      });
  });
}

/** End a session and its tasks, whoever holds them. */
export async function endSession(tx: Tx, id: string) {
  await tx
    .select({ id: agentSessions.id })
    .from(agentSessions)
    .where(eq(agentSessions.id, id))
    .for('update');
  await tx
    .update(agentSessions)
    .set({
      status: 'ended',
      endedAt: new Date(),
      executionToken: null,
      wakeAt: null,
      jobId: null,
      preview: '',
      updatedAt: new Date(),
    })
    .where(
      and(
        or(eq(agentSessions.id, id), eq(agentSessions.parentId, id)),
        inArray(agentSessions.status, ['awake', 'sleeping']),
      ),
    );
}

/** The queue gave up on the job that was running this session. */
export async function abandonSession(id: string, jobId: string) {
  await closeSession(id, { error: 'The worker could not continue this session.' }, { jobId });
}

/**
 * Called with the agent locked, once its administrator changed something that work may have waited
 * for: the budget, the key or the configuration.
 */
export async function wakeAfterError(tx: Tx, agentId: string) {
  const held = await tx
    .select()
    .from(agentSessions)
    .where(
      and(
        eq(agentSessions.agentId, agentId),
        or(
          // One that is trying right now starts counting again.
          and(eq(agentSessions.status, 'awake'), gt(agentSessions.failures, 0)),
          and(
            eq(agentSessions.status, 'sleeping'),
            isNotNull(agentSessions.lastError),
            gt(agentSessions.wakeAt, new Date()),
          ),
        ),
      ),
    )
    // Parents first, the order in which a finishing child locks them.
    .orderBy(asc(agentSessions.createdAt))
    .for('update');
  await inOrder(held, async (session) => {
    await change(tx, session.id, { failures: 0 });
    if (session.status === 'sleeping') await wake(tx, session);
  });
}

/** Queue open sessions whose job is gone: after a resume, or after a worker let one go. */
export async function reconcileSessions() {
  const orphans = await db()
    .select({ id: agentSessions.id, jobId: agentSessions.jobId, jobStatus: jobs.status })
    .from(agentSessions)
    .innerJoin(agents, eq(agents.id, agentSessions.agentId))
    .leftJoin(jobs, eq(jobs.id, agentSessions.jobId))
    .where(
      and(
        inArray(agents.lifecycle, ['shadow', 'live']),
        sql`(${agentSessions.status} = 'awake' OR (${agentSessions.status} = 'sleeping' AND ${agentSessions.wakeAt} IS NOT NULL))`,
        sql`(${jobs.id} IS NULL OR ${jobs.status} NOT IN ('pending', 'claimed'))`,
      ),
    )
    .limit(100);
  for (const orphan of orphans) {
    if (orphan.jobStatus === 'dead') {
      await abandonSession(orphan.id, orphan.jobId!);
      continue;
    }
    await db().transaction(async (tx) => {
      const session = await lock(tx, orphan.id);
      if (!session || (session.status !== 'awake' && !session.wakeAt)) return;
      if (session.status !== 'awake' && session.status !== 'sleeping') return;
      const [job] = session.jobId
        ? await tx.select({ status: jobs.status }).from(jobs).where(eq(jobs.id, session.jobId))
        : [];
      if (job && ['pending', 'claimed', 'dead'].includes(job.status)) return;
      await change(tx, session.id, {
        executionToken: null,
        jobId: await enqueue(tx, session, session.wakeAt ?? new Date()),
      });
    });
  }
}

/**
 * Called with the agent locked. A pause leaves sessions as they are, to continue on resume. A
 * stop ends every session but the mission, which keeps its state and waits to be started again.
 */
export async function endSessionsForStop(tx: Tx, agentId: string) {
  const open = await tx
    .select({ id: agentSessions.id, kind: agentSessions.kind })
    .from(agentSessions)
    .where(
      and(eq(agentSessions.agentId, agentId), inArray(agentSessions.status, ['awake', 'sleeping'])),
    )
    // Parents first, the order in which a finishing child locks them.
    .orderBy(asc(agentSessions.createdAt))
    .for('update');
  await inOrder(open, ({ id, kind }) =>
    change(tx, id, {
      ...(kind === 'mission' ? { status: 'sleeping' } : { status: 'ended', endedAt: new Date() }),
      executionToken: null,
      wakeAt: null,
      jobId: null,
      preview: '',
      failures: 0,
      lastError: 'The agent was stopped.',
    }),
  );
}
