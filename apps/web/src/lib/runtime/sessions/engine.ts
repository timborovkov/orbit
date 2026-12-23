import type { ToolModelMessage } from 'ai';
import { and, eq } from 'drizzle-orm';

import { type BudgetError, isBudgetError } from '@/lib/budgets';
import { db, type Tx } from '@/lib/db';
import { authorizeAction, loadPolicyContext, type PolicyContext } from '@/lib/policy/gateway';
import type { JobRecord } from '@/lib/queue/types';
import { agentClock, agentTimeZone } from '@/lib/runtime/agent-clock';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { type AgentConfig, configSchema, defaultLimits } from '@/lib/runtime/config';
import { MissingOpenRouterCredentialError, ProviderInferenceError } from '@/lib/runtime/errors';
import { resolveModelProfile } from '@/lib/runtime/model-profiles';
import { enqueueOutbound } from '@/lib/runtime/outbound/dispatch';
import {
  buildMessages,
  entriesToCompact,
  summaryInstructions,
  summaryRequest,
  systemPrompt,
} from '@/lib/runtime/sessions/context';
import { routineGuidance } from '@/lib/runtime/sessions/guidance';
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
  savePreview,
  SessionLostError,
  sleepSession,
  storable,
  type StoredCall,
  takeSession,
  unknownOutcome,
  withSession,
  yieldSession,
} from '@/lib/runtime/sessions/store';
import { loadTools, type Toolbox } from '@/lib/runtime/sessions/tools';
import type {
  Session,
  SessionControl,
  SessionTool,
  ToolContext,
  ToolOutcome,
  ToolRun,
} from '@/lib/runtime/sessions/types';
import { reportFailure } from '@/lib/runtime/telemetry';
import { actionIntents, agents, configurations } from '@/lib/schema';

/** How long one job keeps the worker before other agents get a turn. The session continues. */
const TURN_STEPS = 8;
const TURN_MS = 120_000;
const MAX_RESULT_CHARS = 20_000;
/** Shared by the calls of one step, which cannot be summarised apart from each other. */
const MAX_STEP_CHARS = 100_000;
/** Rounds of one step, or of two in turn, with identical results before the engine stops them. */
const MAX_REPEATS = 3;
const MAX_FAILURES = 5;
const MODEL_RETRY_MS = 30_000;
/** A mission is never given up. It asks less and less often instead. */
const MAX_MODEL_RETRY_MS = 24 * 60 * 60_000;
/** A mission never just stops: an agent that names no wake time looks at its work again by then. */
const MISSION_WAKE_MINUTES = 60;

export interface EngineOptions {
  loadTools?: (context: ToolContext) => Promise<Toolbox>;
  fetchImpl?: typeof fetch;
  turnSteps?: number;
  /** Save answers as they are written, in sessions that an administrator is watching. */
  preview?: boolean;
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
  const { session } = await loadSession(sessionId);
  const [row] = await db()
    .select({ agent: agents, config: configurations.config })
    .from(agents)
    .innerJoin(configurations, eq(configurations.id, session.configurationId))
    .where(eq(agents.id, session.agentId));
  const config = configSchema.parse(row.config);
  const { tools, close } = await (options.loadTools ?? loadTools)({
    session,
    agent: row.agent,
    config,
    signal,
  });
  try {
    const guidance = await routineGuidance(row.agent, config);
    await takeSteps({ sessionId, token, slept, signal, options, config, guidance, tools });
  } finally {
    await close();
  }
}

async function takeSteps({
  sessionId,
  token,
  slept,
  signal,
  options,
  config,
  guidance,
  tools,
}: {
  sessionId: string;
  token: string;
  slept: boolean;
  signal: AbortSignal;
  options: EngineOptions;
  config: AgentConfig;
  guidance: readonly string[];
  tools: readonly SessionTool[];
}) {
  const deadline = Date.now() + TURN_MS;
  let timer = slept;
  for (let step = 0; step < (options.turnSteps ?? TURN_STEPS) && Date.now() < deadline; step++) {
    signal.throwIfAborted();
    let { session, entries } = await loadSession(sessionId);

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
      session,
      token,
      profile: resolveModelProfile(config.models, session.kind === 'child' ? 'reading' : 'main'),
      signal,
      fetchImpl: options.fetchImpl,
    };
    let old: typeof entries = [];
    const reply = await callSessionModel({
      ...request,
      system: systemPrompt(session, config, guidance),
      messages: buildMessages(session, entries, agentClock(agentTimeZone(config))),
      tools,
      onPreview:
        options.preview && (session.kind === 'admin_chat' || session.kind === 'playground')
          ? (text) => savePreview(sessionId, token, text)
          : undefined,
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
    } else if (await sleepSession(sessionId, token, idle(session))) return;
  }
  await yieldSession(sessionId, token);
}

/** How a session waits when the agent has not said when to wake it. */
function idle(session: Session) {
  return session.kind === 'mission'
    ? {
        at: new Date(Date.now() + MISSION_WAKE_MINUTES * 60_000),
        reason: 'Look at the mission and the plan again.',
      }
    : { reason: 'Waiting for the next event.' };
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
  const room = Math.min(MAX_RESULT_CHARS, Math.floor(MAX_STEP_CHARS / calls.length));
  for (const call of calls) outcomes.push(await runCall(session, token, call, tools, signal, room));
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
  return await sleepSession(session.id, token, { ...idle(session), error });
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
  room: number,
): Promise<ToolOutcome> {
  if (call.status === 'done') return call.output as ToolOutcome;
  const outcome = limited(await perform(session, token, call, tools, signal), room);
  await markCall(token, call, { status: 'done', output: outcome });
  return outcome;
}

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
  const once = tool.effect === 'write' || (tool.effect === 'read' && tool.once);
  if (call.status === 'started' && once) return unknownOutcome;
  const parsed = tool.input.safeParse(call.input);
  if (!parsed.success)
    return { result: { error: 'Invalid input.', details: parsed.error.issues.slice(0, 5) } };
  const key = `session:${session.id}:${call.seq}:${call.position}`;

  const run: ToolRun = {
    session,
    key,
    token,
    signal,
    update: (change) => withSession(session.id, token, change),
  };
  let intentId = '';
  if (tool.effect !== 'internal') {
    const context = await loadPolicyContext(session.agentId, session.actor, {
      sessionId: session.id,
    });
    if (!context) throw new SessionLostError();
    if (tool.effect === 'outbound')
      return await deliver(context, run, (tx) => tool.propose(tx, parsed.data, run));
    const action = await tool.action(parsed.data);
    if ('error' in action) return { result: action };
    const verdict = await authorizeAction(context, {
      ...action,
      readOnly: tool.effect === 'read',
      idempotencyKey: key,
      // Marks what the agent did, as opposed to what it looked at.
      callKey: tool.effect === 'write' ? key : undefined,
      executionToken: token,
    });
    if (verdict.decision !== 'allow') return refusal(verdict);
    ({ intentId } = verdict);
  }

  await markCall(token, call, { status: 'started' });
  try {
    return await tool.execute(parsed.data, { ...run, intentId });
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
    return once ? unknownOutcome : { result: { error: 'The tool failed.' } };
  }
}

function refusal(verdict: { decision: string; reasons: string[]; id?: string; intentId?: string }) {
  if (verdict.decision === 'needs-approval')
    return { result: { status: 'waiting for approval', actionId: verdict.intentId ?? verdict.id } };
  if (verdict.decision === 'suppressed')
    return { result: { status: 'suppressed', reasons: verdict.reasons } };
  return { result: { error: 'Refused by policy.', reasons: verdict.reasons } };
}

/** Decide on a write and queue its delivery together, so neither exists without the other. */
async function deliver(
  context: PolicyContext,
  { session, key, token }: ToolRun,
  propose: (tx: Tx) => ReturnType<Extract<SessionTool, { effect: 'outbound' }>['propose']>,
): Promise<ToolOutcome> {
  return await db().transaction(async (tx) => {
    if (!(await lockApprovalAgent(tx, session.agentId))) throw new SessionLostError();
    // A repeated call finds its own intent here. Proposing again would see it as someone else's.
    const [earlier] = await tx
      .select()
      .from(actionIntents)
      .where(and(eq(actionIntents.agentId, session.agentId), eq(actionIntents.callKey, key)));
    if (earlier)
      return earlier.decision === 'allow'
        ? { result: { status: 'queued', actionId: earlier.id } }
        : refusal(earlier);
    const proposal = await propose(tx);
    if ('error' in proposal) return { result: proposal };
    const { idempotencyKey, ...candidate } = proposal.candidate;
    let notBefore: Date | undefined;
    if (proposal.respondsTo) {
      const [{ config }] = await tx
        .select({ config: configurations.config })
        .from(configurations)
        .where(eq(configurations.id, session.configurationId));
      const limits = configSchema.parse(config).limits ?? defaultLimits;
      notBefore = new Date(proposal.respondsTo.getTime() + limits.responseDelaySeconds * 1000);
    }
    const verdict = await authorizeAction(
      context,
      {
        ...candidate,
        callKey: key,
        notBefore,
        // A test must never occupy a real target.
        idempotencyKey:
          idempotencyKey && session.simulated
            ? `${session.id}:${idempotencyKey}`
            : (idempotencyKey ?? key),
        executionToken: token,
      },
      tx,
    );
    await proposal.onRecorded?.(verdict.intentId);
    if (verdict.decision === 'needs-approval' && !verdict.created)
      return {
        result: {
          status: 'already waiting for approval',
          actionId: verdict.intentId,
          message:
            'Your earlier proposal for this target waits unchanged. Withdraw it first if you want to replace it.',
        },
      };
    if (verdict.decision !== 'allow') return refusal(verdict);
    const [intent] = await tx
      .select()
      .from(actionIntents)
      .where(eq(actionIntents.id, verdict.intentId));
    const queued = await enqueueOutbound(tx, intent, session.actor);
    if (!queued) return { result: { error: 'Orbit could not queue this action.' } };
    return {
      result: verdict.created
        ? { status: 'queued', actionId: intent.id, notBefore: notBefore?.toISOString() }
        : { status: 'already recorded', actionId: intent.id, delivery: queued.status },
    };
  });
}

function limited(outcome: ToolOutcome, room: number): ToolOutcome {
  const text = JSON.stringify(outcome.result ?? null);
  return {
    ...outcome,
    result:
      text.length <= room
        ? storable(outcome.result)
        : storable({ truncated: true, text: text.slice(0, room) }),
  };
}

async function isRepeating(sessionId: string, seq: number) {
  const steps: string[] = [];
  for (const period of [1, 2]) {
    // A step's calls and its results are consecutive entries.
    while (steps.length < period * MAX_REPEATS) {
      const calls = await callsOf(sessionId, seq - steps.length * 2);
      if (!calls.length) return false;
      steps.push(JSON.stringify(calls.map(({ tool, input, output }) => [tool, input, output])));
    }
    if (steps.every((step, index) => step === steps[index % period])) return true;
  }
  return false;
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
      unavailable: true,
    });
    return;
  }
  if (error instanceof MissingOpenRouterCredentialError) {
    const missing =
      'No OpenRouter credential available. Save a key for this agent under Settings, or set OPENROUTER_API_KEY on the server.';
    await closeSession(id, { error: missing }, token);
    return;
  }
  // Anything else is ours or the database's: the queue retries the job with its own backoff.
  if (!(error instanceof ProviderInferenceError)) throw error;
  const { session } = await loadSession(id);
  const failures = session.failures + 1;
  if (failures >= MAX_FAILURES && session.kind !== 'mission') {
    await closeSession(id, { error: error.message }, token);
    return;
  }
  await sleepSession(id, token, {
    at: new Date(Date.now() + Math.min(MAX_MODEL_RETRY_MS, MODEL_RETRY_MS * 2 ** (failures - 1))),
    reason: 'Trying the model again.',
    error: error.message,
    failures,
    unavailable: true,
  });
}
