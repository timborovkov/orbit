import type { ToolModelMessage } from 'ai';
import { eq } from 'drizzle-orm';

import { type BudgetError, isBudgetError } from '@/lib/budgets';
import { db } from '@/lib/db';
import { authorizeAction, loadPolicyContext } from '@/lib/policy/gateway';
import type { JobRecord } from '@/lib/queue/types';
import { agentClock, agentTimeZone } from '@/lib/runtime/agent-clock';
import { configSchema } from '@/lib/runtime/config';
import { MissingOpenRouterCredentialError, ProviderInferenceError } from '@/lib/runtime/errors';
import { modelProfiles, resolveModelProfile } from '@/lib/runtime/model-profiles';
import {
  buildMessages,
  entriesToCompact,
  summaryInstructions,
  summaryRequest,
  systemPrompt,
} from '@/lib/runtime/sessions/context';
import { callSessionModel } from '@/lib/runtime/sessions/model';
import {
  appendEntry,
  callsOf,
  closeSession,
  loadSession,
  markCall,
  readInbox,
  recordStep,
  recordSummary,
  releaseSession,
  SessionLostError,
  sleepSession,
  storable,
  type StoredCall,
  takeSession,
  withSession,
  yieldSession,
} from '@/lib/runtime/sessions/store';
import { sessionTools } from '@/lib/runtime/sessions/tools';
import type {
  Session,
  SessionControl,
  SessionTool,
  ToolOutcome,
  ToolRun,
} from '@/lib/runtime/sessions/types';
import { reportFailure } from '@/lib/runtime/telemetry';
import { agents, configurations } from '@/lib/schema';

/** How long one job keeps the worker before other agents get a turn. The session continues. */
const TURN_STEPS = 8;
const TURN_MS = 120_000;
const MAX_RESULT_CHARS = 20_000;
/** Identical steps with identical results before the engine stops the loop itself. */
const MAX_REPEATS = 3;
const MAX_FAILURES = 5;

export interface EngineOptions {
  tools?: (session: Session, enabledTools: readonly string[]) => readonly SessionTool[];
  fetchImpl?: typeof fetch;
  turnSteps?: number;
}

/** Run one job's worth of a session: think, act, see the result, and repeat. */
export async function runSession(
  job: Pick<JobRecord, 'id' | 'payload'>,
  signal: AbortSignal,
  options: EngineOptions = {},
) {
  const held = await takeSession(job);
  if (!held) return;
  const { sessionId, token } = held;
  try {
    await work(sessionId, token, held.slept, signal, options);
  } catch (error) {
    if (error instanceof SessionLostError || signal.aborted) return;
    await stopAfterError(sessionId, token, error);
  }
}

async function work(
  sessionId: string,
  token: string,
  slept: boolean,
  signal: AbortSignal,
  options: EngineOptions,
) {
  const deadline = Date.now() + TURN_MS;
  let timer = slept;
  for (let step = 0; step < (options.turnSteps ?? TURN_STEPS) && Date.now() < deadline; step++) {
    signal.throwIfAborted();
    let { session, entries } = await loadSession(sessionId);
    const [agent] = await db()
      .select({ enabledTools: agents.enabledTools, config: configurations.config })
      .from(agents)
      .innerJoin(configurations, eq(configurations.id, session.configurationId))
      .where(eq(agents.id, session.agentId));
    const config = configSchema.parse(agent.config);
    const tools = (options.tools ?? sessionTools)(session, agent.enabledTools);

    // A previous worker may have stopped between a step and its results.
    const last = entries.at(-1);
    if (last?.kind === 'assistant') {
      const calls = await callsOf(sessionId, last.seq);
      if (calls.length) {
        if (await act(session, token, calls, tools, signal)) return;
        continue;
      }
    }

    await readInbox(sessionId, token, timer);
    timer = false;
    ({ session, entries } = await loadSession(sessionId));

    const request = {
      agentId: session.agentId,
      sessionId,
      token,
      profile: resolveModelProfile(modelProfiles(config), 'main'),
      signal,
      fetchImpl: options.fetchImpl,
    };
    let old: typeof entries = [];
    const reply = await callSessionModel({
      ...request,
      system: systemPrompt(session, config),
      messages: buildMessages(session, entries, agentClock(agentTimeZone(config))),
      tools,
      onContextLength: (length) => (old = entriesToCompact(entries, length)).length > 0,
    });
    if (!reply) {
      const summary = await callSessionModel({
        ...request,
        system: summaryInstructions,
        messages: summaryRequest(session, old),
        tools: [],
      });
      if (!summary?.text) throw new ProviderInferenceError('The model returned an empty summary.');
      await recordSummary(sessionId, token, {
        summary: summary.text,
        contextFrom: old[old.length - 1].seq + 1,
        costMicros: summary.costMicros,
      });
      continue;
    }
    await recordStep(sessionId, token, reply);
    if (reply.calls.length) {
      const { nextSeq } = session;
      if (await act(session, token, await callsOf(sessionId, nextSeq), tools, signal)) return;
    } else if (session.kind === 'child') {
      await closeSession(
        sessionId,
        reply.text ? { report: reply.text } : { error: 'The task ended without a report.' },
        token,
      );
      return;
    } else if (await sleepSession(sessionId, token, { reason: 'Waiting for the next event.' }))
      return;
  }
  await yieldSession(sessionId, token);
}

/** Run a step's calls in order and log their results. True when the session stopped. */
async function act(
  session: Session,
  token: string,
  calls: StoredCall[],
  tools: readonly SessionTool[],
  signal: AbortSignal,
) {
  const outcomes: ToolOutcome[] = [];
  for (const call of calls) outcomes.push(await runCall(session, token, call, tools, signal));
  const message: ToolModelMessage = {
    role: 'tool',
    content: calls.map((call, index) => ({
      type: 'tool-result',
      toolCallId: call.callId,
      toolName: call.tool,
      output: { type: 'json', value: outcomes[index].result as never },
    })),
  };
  await withSession(session.id, token, (tx, current) => appendEntry(tx, current, 'tools', message));
  const control = outcomes.findLast((outcome) => outcome.control)?.control;
  if (control) return await follow(session, token, control);
  if (!(await isRepeating(session.id, calls[0].seq))) return false;
  const error = 'Stopped after repeating the same step without any change.';
  if (session.kind === 'child') {
    await closeSession(session.id, { error }, token);
    return true;
  }
  return await sleepSession(session.id, token, { reason: 'Waiting for the next event.', error });
}

async function follow(session: Session, token: string, control: SessionControl) {
  if (control.type === 'finish') {
    await closeSession(session.id, { report: control.report }, token);
    return true;
  }
  return await sleepSession(session.id, token, {
    at: new Date(Date.now() + control.minutes * 60_000),
    reason: control.reason,
  });
}

async function runCall(
  session: Session,
  token: string,
  call: StoredCall,
  tools: readonly SessionTool[],
  signal: AbortSignal,
): Promise<ToolOutcome> {
  if (call.status === 'done') return call.output as ToolOutcome;
  const outcome = limited(await perform(session, token, call, tools, signal));
  await markCall(token, call, { status: 'done', output: outcome });
  return outcome;
}

const unknownOutcome = {
  result: {
    status: 'unknown',
    message:
      'This was interrupted and may or may not have taken effect. Check before you try it again.',
  },
};

async function perform(
  session: Session,
  token: string,
  call: StoredCall,
  tools: readonly SessionTool[],
  signal: AbortSignal,
): Promise<ToolOutcome> {
  signal.throwIfAborted();
  const tool = tools.find(({ name }) => name === call.tool);
  if (!tool) return { result: { error: `There is no tool named ${call.tool}.` } };
  if (call.status === 'started' && tool.effect === 'write') return unknownOutcome;
  const parsed = tool.input.safeParse(call.input);
  if (!parsed.success)
    return { result: { error: 'Invalid input.', details: parsed.error.issues.slice(0, 5) } };
  const key = `session:${session.id}:${call.seq}:${call.position}`;

  if (tool.effect !== 'internal') {
    const context = await loadPolicyContext(session.agentId, session.actor, null, db(), {
      sessionId: session.id,
    });
    if (!context) throw new SessionLostError();
    const verdict = await authorizeAction(context, {
      ...tool.action(parsed.data),
      readOnly: tool.effect === 'read',
      idempotencyKey: key,
      executionToken: token,
    });
    if (verdict.decision === 'needs-approval')
      return { result: { status: 'waiting for approval', actionId: verdict.intentId } };
    if (verdict.decision === 'suppressed')
      return { result: { status: 'suppressed', reasons: verdict.reasons } };
    if (verdict.decision === 'deny')
      return { result: { error: 'Refused by policy.', reasons: verdict.reasons } };
  }

  await markCall(token, call, { status: 'started' });
  const run: ToolRun = {
    session,
    key,
    token,
    signal,
    update: (change) => withSession(session.id, token, change),
  };
  try {
    return await tool.execute(parsed.data, run);
  } catch (error) {
    if (
      error instanceof SessionLostError ||
      signal.aborted ||
      (isBudgetError(error) && error.kind === 'cancelled') ||
      // Its only effect is a database write, so repeating it later is safe.
      tool.effect === 'internal'
    )
      throw error;
    if (isBudgetError(error)) return { result: { error: error.message } };
    reportFailure('worker.runtime', { agentId: session.agentId }, error);
    return tool.effect === 'write' ? unknownOutcome : { result: { error: 'The tool failed.' } };
  }
}

function limited(outcome: ToolOutcome): ToolOutcome {
  const text = JSON.stringify(outcome.result ?? null);
  return {
    ...outcome,
    result:
      text.length <= MAX_RESULT_CHARS
        ? storable(outcome.result)
        : storable({ truncated: true, text: text.slice(0, MAX_RESULT_CHARS) }),
  };
}

async function isRepeating(sessionId: string, seq: number) {
  const signatures = [];
  // A step's calls and its results are consecutive entries.
  for (let index = 0; index < MAX_REPEATS; index++) {
    const calls = await callsOf(sessionId, seq - index * 2);
    if (!calls.length) return false;
    signatures.push(JSON.stringify(calls.map(({ tool, input, output }) => [tool, input, output])));
  }
  return new Set(signatures).size === 1;
}

/** The first moment a used-up budget is available again. Budgets renew on UTC days and months. */
export function budgetRenewal(kind: BudgetError['kind'], now = new Date()) {
  const month = kind.startsWith('monthly');
  return new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth() + (month ? 1 : 0),
      month ? 1 : now.getUTCDate() + 1,
    ),
  );
}

async function stopAfterError(id: string, token: string, error: unknown) {
  if (isBudgetError(error)) {
    // Paused, stopped or taken over. A paused agent's session continues after the resume.
    if (error.kind === 'cancelled') {
      await releaseSession(id, token);
      return;
    }
    if (error.kind === 'unknown-price') {
      await closeSession(id, { error: error.message }, token);
      return;
    }
    await sleepSession(id, token, {
      at: budgetRenewal(error.kind),
      reason: 'Waiting for the budget to renew.',
      error: error.message,
    });
    return;
  }
  if (error instanceof MissingOpenRouterCredentialError) {
    await closeSession(id, { error: error.message }, token);
    return;
  }
  // Anything else is ours or the database's: the queue retries the job with its own backoff.
  if (!(error instanceof ProviderInferenceError)) throw error;
  const { session } = await loadSession(id);
  const failures = session.failures + 1;
  if (failures >= MAX_FAILURES) {
    await closeSession(id, { error: error.message }, token);
    return;
  }
  await sleepSession(id, token, {
    at: new Date(Date.now() + 30_000 * 2 ** (failures - 1)),
    reason: 'Trying the model again.',
    error: error.message,
    failures,
  });
}
