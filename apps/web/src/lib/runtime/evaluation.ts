import { and, asc, eq, inArray, isNotNull, isNull, like, lte, ne, or, sql } from 'drizzle-orm';

import { db, type Tx } from '@/lib/db';
import { inOrder } from '@/lib/in-order';
import { canStartSession } from '@/lib/lifecycle';
import { redactValue } from '@/lib/observability/redact';
import { channelForRun } from '@/lib/runtime/channels/registry';
import { buildEmailDraftInput } from '@/lib/runtime/email/receive';
import { DEEP_MEMORY_LIMIT, type RecalledMemory } from '@/lib/runtime/memory/types';
import { createSession, endSession, postEvent } from '@/lib/runtime/sessions/store';
import type { Session } from '@/lib/runtime/sessions/types';
import { hashContract } from '@/lib/runtime/treg/catalog';
import { loadXReplyTarget } from '@/lib/runtime/x/reply';
import { X_PROVIDER } from '@/lib/runtime/x/types';
import {
  actionIntents,
  agents,
  agentSessions,
  configurations,
  emailMessages,
  evaluationCases,
  type EvaluationCaseSource,
  evaluationComparisons,
  type EvaluationEvent,
  type RecordedResult,
  runs,
  sessionInbox,
  sessionToolCalls,
} from '@/lib/schema';

const MAX_RECORDED = 20;
const MAX_RECORDED_CHARS = 18_000;
/** Tools that change only the agent's own mind have no outside result to record. */
const OWN_TOOLS = ['update_plan', 'update_notes', 'search_history', 'sleep', 'finish', 'delegate'];

/** The results a conversation got from outside, so that every version meets the same world. */
async function recordedResults(tx: Tx, sessionId: string): Promise<RecordedResult[]> {
  const calls = await tx
    .select({
      tool: sessionToolCalls.tool,
      input: sessionToolCalls.input,
      output: sessionToolCalls.output,
    })
    .from(sessionToolCalls)
    .innerJoin(agentSessions, eq(agentSessions.id, sessionToolCalls.sessionId))
    // A write was suppressed here and is suppressed again. What came of it is not a result.
    .leftJoin(
      actionIntents,
      and(
        eq(actionIntents.sessionId, sessionToolCalls.sessionId),
        eq(
          actionIntents.callKey,
          sql`concat_ws(':', 'session', ${sessionToolCalls.sessionId}, ${sessionToolCalls.seq}, ${sessionToolCalls.position})`,
        ),
      ),
    )
    .where(
      and(
        or(eq(agentSessions.id, sessionId), eq(agentSessions.parentId, sessionId)),
        eq(sessionToolCalls.status, 'done'),
        isNull(actionIntents.id),
      ),
    )
    .orderBy(
      asc(agentSessions.createdAt),
      asc(sessionToolCalls.seq),
      asc(sessionToolCalls.position),
    );
  const recorded = new Map<string, RecordedResult>();
  for (const { tool, input, output } of calls) {
    const result = redactValue((output as { result?: unknown } | null)?.result ?? null, {
      captureContent: true,
    });
    if (
      OWN_TOOLS.includes(tool) ||
      (result && typeof result === 'object' && 'error' in result) ||
      JSON.stringify(result).length > MAX_RECORDED_CHARS
    )
      continue;
    const inputHash = hashContract(input);
    recorded.set(`${tool}:${inputHash}`, { tool, inputHash, input, output: result });
  }
  return [...recorded.values()].slice(0, MAX_RECORDED);
}

export type CaseSource =
  { sessionId: string } | { runId: string } | { emailMessageId: string } | { text: string };

type Snapshot = {
  sourceKind: EvaluationCaseSource;
  sourceChannel?: string;
  sourceRunId?: string | null;
  sourceSessionId?: string;
  sourceEmailMessageId?: string;
  events: EvaluationEvent[];
  recorded: RecordedResult[];
};

const outside = (type: string, body: string, recipients: string[] = []): EvaluationEvent => ({
  source: 'external',
  type: `${type}.event`,
  body: recipients.length ? `With: ${recipients.join(', ')}\n\n${body}` : body,
});

/** Copy what the agent was given, so the case stays the same whatever happens to its source. */
async function snapshot(
  tx: Tx,
  agentId: string,
  source: CaseSource,
): Promise<Snapshot | { error: string }> {
  if ('text' in source) {
    const text = source.text.trim();
    if (!text) return { error: 'The case needs something for the agent to read.' };
    return { sourceKind: 'playground', events: [outside('test', text)], recorded: [] };
  }
  if ('sessionId' in source) {
    const said = await tx
      .select({ source: sessionInbox.source, type: sessionInbox.type, body: sessionInbox.body })
      .from(sessionInbox)
      .innerJoin(agentSessions, eq(agentSessions.id, sessionInbox.sessionId))
      .where(
        and(
          eq(agentSessions.id, source.sessionId),
          eq(agentSessions.agentId, agentId),
          eq(agentSessions.kind, 'playground'),
          // Reports and other notices follow from what the agent does.
          like(sessionInbox.key, 'test:%'),
          ne(sessionInbox.source, 'orbit'),
        ),
      )
      .orderBy(asc(sessionInbox.createdAt), asc(sessionInbox.id));
    if (!said.length) return { error: 'Conversation not found for this agent.' };
    return {
      sourceKind: 'playground',
      sourceSessionId: source.sessionId,
      events: said as EvaluationEvent[],
      recorded: await recordedResults(tx, source.sessionId),
    };
  }
  if ('runId' in source) {
    const [run] = await tx
      .select()
      .from(runs)
      .where(and(eq(runs.id, source.runId), eq(runs.agentId, agentId), ne(runs.origin, 'replay')));
    if (!run) return { error: 'Run not found for this agent.' };
    const channel = channelForRun(run)?.id;
    if (run.origin !== 'playground' && !channel)
      return { error: 'The source channel is unavailable.' };
    let { recipients } = run;
    // Older X discovery runs did not record whom they were about.
    if (!recipients.length && channel === X_PROVIDER) {
      const target = await loadXReplyTarget(tx, agentId, { runId: run.id });
      if (target) recipients = [target.recipient];
    }
    const [received] = await tx
      .select({ id: emailMessages.id })
      .from(emailMessages)
      .where(and(eq(emailMessages.runId, run.id), eq(emailMessages.agentId, agentId)));
    return {
      sourceKind: channel ? 'channel' : 'playground',
      sourceChannel: channel,
      sourceRunId: run.id,
      sourceEmailMessageId: received?.id,
      events: [outside(channel ?? 'test', run.input, recipients)],
      recorded: run.result.toolFixtures ?? [],
    };
  }
  const [message] = await tx
    .select()
    .from(emailMessages)
    .where(and(eq(emailMessages.id, source.emailMessageId), eq(emailMessages.agentId, agentId)));
  if (!message) return { error: 'Inbound email message not found for this agent.' };
  const [run] = message.runId
    ? await tx
        .select({ result: runs.result })
        .from(runs)
        .where(and(eq(runs.id, message.runId), eq(runs.agentId, agentId)))
    : [];
  return {
    sourceKind: 'email',
    sourceChannel: 'email',
    sourceRunId: run ? message.runId : null,
    sourceEmailMessageId: source.emailMessageId,
    events: [outside('email', await buildEmailDraftInput(tx, message))],
    recorded: run?.result.toolFixtures ?? [],
  };
}

export async function saveEvaluationCase(input: {
  actor: string;
  agentId: string;
  title: string;
  source: CaseSource;
  /** Written by the administrator. They come before the recorded ones. */
  results?: RecordedResult[];
}): Promise<{ caseId: string } | { error: string }> {
  const title = input.title.trim();
  if (!title) return { error: 'Give this case a short title.' };
  return await db().transaction(async (tx) => {
    const found = await snapshot(tx, input.agentId, input.source);
    if ('error' in found) return found;
    const { recorded, ...values } = found;
    const [row] = await tx
      .insert(evaluationCases)
      .values({
        ...values,
        agentId: input.agentId,
        title,
        toolFixtures: [...(input.results ?? []), ...recorded].slice(0, MAX_RECORDED),
        actor: input.actor,
      })
      .returning({ id: evaluationCases.id });
    return { caseId: row.id };
  });
}

/**
 * What the agent remembers that bears on the case, read once so that both versions get the same.
 * Facts about a person stay out. So does anything learned from one when the case is a message
 * from someone else; an administrator's own try may use it.
 */
async function recallForCase(tx: Tx, agentId: string, text: string, ownTry: boolean) {
  const rows = await tx.execute<Omit<RecalledMemory, 'learnedAt'> & { learnedAt: Date | string }>(
    sql`
    WITH terms AS (
      SELECT string_agg(quote_literal(term), ' | ')::tsquery AS query
      FROM unnest(tsvector_to_array(to_tsvector('english', ${text.slice(0, 2000)}))) AS term
    )
    SELECT id, revision, subject_kind AS "subjectKind", subject, topic, fact, note,
      learned_at AS "learnedAt"
    FROM agent_memories CROSS JOIN terms
    WHERE agent_id = ${agentId} AND subject_kind <> 'person'
      AND (expires_on IS NULL OR expires_on > (now() AT TIME ZONE 'UTC')::date)
      AND search_vector @@ terms.query
      AND EXISTS (SELECT 1 FROM memory_evidence evidence
        WHERE evidence.agent_id = agent_memories.agent_id
          AND evidence.source_kind = agent_memories.source_kind
          AND evidence.source_id = agent_memories.source_id
          AND (${ownTry} OR evidence.person_identity_id IS NULL))
    ORDER BY ts_rank_cd(search_vector, terms.query) DESC, id
    LIMIT ${DEEP_MEMORY_LIMIT}`,
  );
  return [...rows].map(({ note, learnedAt, ...memory }): RecalledMemory => ({
    ...memory,
    ...(note && { note }),
    learnedAt: new Date(learnedAt).toISOString(),
  }));
}

export async function startEvaluationComparison(input: {
  actor: string;
  agentId: string;
  caseId: string;
  leftConfigurationId: string;
  leftTag?: string;
  rightConfigurationId: string;
  rightTag?: string;
}): Promise<{ comparisonId: string } | { error: string }> {
  const { actor, agentId } = input;
  const versions = [input.leftConfigurationId, input.rightConfigurationId];
  if (versions[0] === versions[1])
    return { error: 'Choose two different configuration versions to compare.' };
  return await db().transaction(async (tx) => {
    const [agent] = await tx.select().from(agents).where(eq(agents.id, agentId)).for('update');
    if (!agent) return { error: 'Agent not found.' };
    if (!canStartSession(agent.lifecycle))
      return {
        error:
          agent.lifecycle === 'paused'
            ? 'This agent is paused. Resume it before starting a comparison.'
            : 'This agent is stopped. Change its lifecycle before starting a comparison.',
      };
    const [evaluationCase] = await tx
      .select()
      .from(evaluationCases)
      .where(and(eq(evaluationCases.id, input.caseId), eq(evaluationCases.agentId, agentId)));
    if (!evaluationCase) return { error: 'Evaluation case not found.' };
    const known = await tx
      .select({ id: configurations.id })
      .from(configurations)
      .where(and(inArray(configurations.id, versions), eq(configurations.agentId, agentId)));
    if (known.length !== 2) return { error: 'One of the selected configurations is unavailable.' };

    const { events } = evaluationCase;
    const memorySnapshot = await recallForCase(
      tx,
      agentId,
      events.map(({ body }) => body).join('\n'),
      evaluationCase.sourceKind === 'playground',
    );
    const sides = await inOrder(versions, async (configurationId) => {
      const sessionId = await createSession(tx, {
        agentId,
        configurationId,
        kind: 'evaluation',
        simulated: true,
        objective: '',
        actor,
        memorySnapshot,
      });
      await postCaseEvent(tx, sessionId, events, 0);
      return sessionId;
    });
    const [comparison] = await tx
      .insert(evaluationComparisons)
      .values({
        ...input,
        leftSessionId: sides[0],
        rightSessionId: sides[1],
        status: 'running',
      })
      .returning({ id: evaluationComparisons.id });
    return { comparisonId: comparison.id };
  });
}

const postCaseEvent = (tx: Tx, sessionId: string, events: EvaluationEvent[], index: number) =>
  postEvent(tx, sessionId, { key: `case:${index}`, ...events[index] });

/**
 * Give one side its next event once it has finished with the one before. Going to sleep is the
 * end of an answer, whether or not the agent plans to wake up. True when the side is done.
 */
async function advanceSide(tx: Tx, sessionId: string | null, events: EvaluationEvent[]) {
  const [session] = sessionId
    ? await tx.select().from(agentSessions).where(eq(agentSessions.id, sessionId)).for('update')
    : [];
  if (!session) return { error: 'The session of one version is gone.' };
  if (session.status === 'awake') return false;
  // A failed attempt at the model is tried again by the engine.
  if (session.status === 'sleeping' && session.failures) return false;
  if (session.lastError) return { error: session.lastError };
  if (session.status === 'ended') return true;
  const [open] = await tx
    .select({ id: agentSessions.id })
    .from(agentSessions)
    .where(
      and(
        eq(agentSessions.parentId, session.id),
        inArray(agentSessions.status, ['awake', 'sleeping']),
      ),
    )
    .limit(1);
  if (open) return false;
  const given = await tx
    .select({ key: sessionInbox.key, deliveredSeq: sessionInbox.deliveredSeq })
    .from(sessionInbox)
    .where(eq(sessionInbox.sessionId, session.id));
  if (given.some(({ deliveredSeq }) => deliveredSeq === null)) return false;
  const next = given.filter(({ key }) => key.startsWith('case:')).length;
  if (next < events.length) {
    await postCaseEvent(tx, session.id, events, next);
    return false;
  }
  await endSession(tx, session.id);
  return true;
}

async function advanceComparison(comparisonId: string) {
  await db().transaction(async (tx) => {
    // The agent comes first, as in a lifecycle change.
    await tx.execute(sql`SELECT 1 FROM agents WHERE id =
      (SELECT agent_id FROM evaluation_comparisons WHERE id = ${comparisonId}) FOR KEY SHARE`);
    const [comparison] = await tx
      .select()
      .from(evaluationComparisons)
      .where(
        and(
          eq(evaluationComparisons.id, comparisonId),
          eq(evaluationComparisons.status, 'running'),
        ),
      )
      .for('update');
    if (!comparison) return;
    const [{ events }] = await tx
      .select({ events: evaluationCases.events })
      .from(evaluationCases)
      .where(eq(evaluationCases.id, comparison.caseId));
    const sides = [comparison.leftSessionId, comparison.rightSessionId];
    const states = await inOrder(sides, (side) => advanceSide(tx, side, events));
    const failed = states.find((state) => typeof state === 'object');
    if (!failed && states.includes(false)) return;
    if (failed)
      await inOrder(
        sides.filter((side) => side !== null),
        (side) => endSession(tx, side),
      );
    await tx
      .update(evaluationComparisons)
      .set({
        status: failed ? 'failed' : 'completed',
        error: failed?.error ?? null,
        finishedAt: new Date(),
      })
      .where(eq(evaluationComparisons.id, comparisonId));
  });
}

const comparisonOf = (sessionId: string) =>
  or(
    eq(evaluationComparisons.leftSessionId, sessionId),
    eq(evaluationComparisons.rightSessionId, sessionId),
  );

/** Called after a session's turn. Does nothing for sessions that are not being compared. */
export async function continueEvaluation(sessionId: string) {
  const [comparison] = await db()
    .select({ id: evaluationComparisons.id })
    .from(evaluationComparisons)
    .where(and(comparisonOf(sessionId), eq(evaluationComparisons.status, 'running')));
  if (comparison) await advanceComparison(comparison.id);
}

/** Catches comparisons whose worker stopped between a turn and its follow-up. */
export async function reconcileEvaluations() {
  const open = await db()
    .select({ id: evaluationComparisons.id })
    .from(evaluationComparisons)
    .where(
      and(
        eq(evaluationComparisons.status, 'running'),
        isNotNull(evaluationComparisons.leftSessionId),
      ),
    )
    .limit(100);
  for (const { id } of open) await advanceComparison(id);
}

/** Called with the agent locked, after a stop has ended its sessions. */
export async function failEvaluationsForStop(tx: Tx, agentId: string) {
  await tx
    .update(evaluationComparisons)
    .set({ status: 'failed', error: 'The agent was stopped.', finishedAt: new Date() })
    .where(
      and(eq(evaluationComparisons.agentId, agentId), eq(evaluationComparisons.status, 'running')),
    );
}

/** The case a session answers, or null when it is not part of an evaluation. */
async function evaluatedCase({ id, kind, parentId }: Session) {
  const root = kind === 'child' ? parentId : kind === 'evaluation' ? id : null;
  if (!root) return null;
  const [found] = await db()
    .select({
      kind: agentSessions.kind,
      recorded: evaluationCases.toolFixtures,
      createdAt: evaluationCases.createdAt,
      emailMessageId: evaluationCases.sourceEmailMessageId,
    })
    .from(agentSessions)
    .leftJoin(evaluationComparisons, comparisonOf(root))
    .leftJoin(evaluationCases, eq(evaluationCases.id, evaluationComparisons.caseId))
    .where(eq(agentSessions.id, root));
  return found?.kind === 'evaluation' ? found : null;
}

/** The recorded results a session may use, or null when it is not part of an evaluation. */
export async function evaluationResults(session: Session) {
  const found = await evaluatedCase(session);
  return found && (found.recorded ?? []);
}

/** When the case of an evaluation happened. Undefined for any other session. */
export async function evaluationMoment(session: Session) {
  const found = await evaluatedCase(session);
  if (!found) return;
  return found.emailMessageId
    ? sql`(select coalesce(ingested_at, received_at) from email_messages where id = ${found.emailMessageId})`
    : (found.createdAt ?? session.createdAt);
}

/**
 * The part of the mailbox an evaluation may see: what was there when the case happened. Later
 * messages, and the answer the agent really gave, would tell a version what to write.
 */
export async function evaluationMailbox(session: Session) {
  const found = await evaluatedCase(session);
  if (!found) return;
  const { emailMessageId, createdAt } = found;
  if (emailMessageId)
    return {
      messages: sql`(${emailMessages.receivedAt}, ${emailMessages.id}) <= (
        select received_at, id from email_messages where id = ${emailMessageId})`,
      answers: sql`${actionIntents.createdAt} < (
        select coalesce(ingested_at, received_at) from email_messages where id = ${emailMessageId})`,
    };
  const at = createdAt ?? session.createdAt;
  return {
    messages: lte(sql`coalesce(${emailMessages.ingestedAt}, ${emailMessages.receivedAt})`, at),
    answers: lte(actionIntents.createdAt, at),
  };
}
