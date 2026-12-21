import { eq } from 'drizzle-orm';

import { budgetViolationMessage } from '@/lib/budgets';
import { db } from '@/lib/db';
import { canEnqueueSimulation } from '@/lib/lifecycle';
import { channelForRun } from '@/lib/runtime/channels/registry';
import {
  PAID_STEP_BURN_MESSAGE,
  RetryableInfrastructureError,
  retryableStore,
} from '@/lib/runtime/errors';
import { openRouterInference } from '@/lib/runtime/openrouter';
import { prepareRunTools } from '@/lib/runtime/resources';
import { enqueueSimulation } from '@/lib/runtime/run-admission';
import { claimRun, type SimulationJobClaim } from '@/lib/runtime/run/claim';
import { loadRunContext } from '@/lib/runtime/run/context';
import { recordRunFailure } from '@/lib/runtime/run/failure';
import { finalizeRun } from '@/lib/runtime/run/finalize';
import { prepareRunInputs } from '@/lib/runtime/run/inputs';
import { createModelGate, lazyModelCall } from '@/lib/runtime/run/model-gate';
import { checkpointRun, simulationOptions } from '@/lib/runtime/run/options';
import { updateIfOwned } from '@/lib/runtime/run/ownership';
import type {
  PreparedRun,
  ReplayOptions,
  RunBase,
  RunContext,
  RunOutcome,
  RunScope,
} from '@/lib/runtime/run/scope';
import {
  hasSimulationProgress,
  type ModelCall,
  simulate,
  SIMULATION_JOB_TYPE,
} from '@/lib/runtime/simulation';
import { createRunTelemetry } from '@/lib/runtime/telemetry';
import { runs } from '@/lib/schema';
import { type ToolFlow } from '@/lib/tool-access';

/** Queues then processes inline — used by persistence tests and local sync callers. */
export async function executeSimulation(
  params: {
    actor: string;
    agentId: string;
    configurationId: string;
    input: string;
    toolFlow?: ToolFlow;
  },
  inference: (key: string) => ModelCall = openRouterInference,
) {
  const queued = await enqueueSimulation(params);
  if ('error' in queued && queued.error) return queued;
  if (!('runId' in queued) || !queued.runId) return { error: 'Failed to queue simulation.' };
  await processSimulationRun(queued.runId, inference);
  return {
    message: 'Run saved. Inspect its decisions and drafts in run history.',
    runId: queued.runId,
  };
}

async function processSimulationRun(
  runId: string,
  inference: (key: string) => ModelCall = openRouterInference,
  externalSignal?: AbortSignal,
  claim?: SimulationJobClaim,
  origin: typeof runs.$inferSelect.origin = 'playground',
  replay?: ReplayOptions,
) {
  const claimed = await claimRun(runId, origin, claim);
  if (!claimed) return;
  const adapter = channelForRun({ origin, channel: replay?.channel ?? claimed.run.channel });
  const profile = adapter?.run;
  const channelMode = profile?.mode;
  if (claimed.skip) {
    if (
      origin !== 'replay' &&
      profile?.recover &&
      claimed.run.status === 'completed' &&
      !claimed.run.result.error
    ) {
      const recover = profile.recover;
      await retryableStore(() =>
        recover({
          agentId: claimed.run.agentId,
          runId: claimed.run.id,
          actor: claimed.run.actor,
          result: claimed.run.result,
        }),
      );
    }
    return;
  }

  const { run, config, budgets, executionToken, expiresAt, agent } = claimed;
  if (run.channel && !adapter) {
    const message = 'The run’s channel adapter is unavailable.';
    await retryableStore(() =>
      updateIfOwned(run.id, executionToken, {
        status: 'failed',
        finishedAt: new Date(),
        result: { steps: [], actions: [], error: message },
      }),
    );
    return;
  }
  // Refuse model work for paused/stopped agents even if a job was already claimed.
  if (!canEnqueueSimulation(agent.lifecycle)) {
    const message =
      agent.lifecycle === 'paused'
        ? 'Agent is paused. Resume it before starting new work.'
        : 'Agent is stopped. Change its lifecycle before starting new work.';
    await retryableStore(() =>
      updateIfOwned(run.id, executionToken, {
        status: 'failed',
        finishedAt: new Date(),
        deferReason: message,
        result: {
          steps: [],
          actions: [],
          error: message,
        },
      }),
    );
    return;
  }
  // Reconstruct the original start so deadline checks accumulate across retries.
  const startedAt = new Date(expiresAt.getTime() - budgets.runDeadlineSeconds * 1000);
  const remainingMs = expiresAt.getTime() - Date.now();
  if (remainingMs <= 0) {
    await retryableStore(() =>
      updateIfOwned(run.id, executionToken, {
        status: 'interrupted',
        finishedAt: new Date(),
        deferReason: budgetViolationMessage('run-deadline'),
      }),
    );
    return;
  }
  const deadlineSignal = AbortSignal.timeout(remainingMs);
  const signal = externalSignal
    ? AbortSignal.any([deadlineSignal, externalSignal])
    : deadlineSignal;

  const adminChat = origin === 'admin_chat';
  const telemetry = createRunTelemetry({
    runId: run.id,
    agentId: run.agentId,
    configurationId: config.id,
    version: config.version,
    jobId: claim?.jobId,
    lifecycle: agent.lifecycle,
    trigger: origin,
    allowContentCapture: !adminChat && (!adapter || profile?.allowContentCapture === true),
  });
  const failureCorrelation = (extra: { stage?: 'evaluator' | 'main' } = {}) => ({
    runId: run.id,
    agentId: run.agentId,
    jobId: claim?.jobId,
    lifecycle: agent.lifecycle,
    traceId: telemetry.traceId,
    ...extra,
  });
  const deferred = new RetryableInfrastructureError('Evaluator retry scheduled.');
  let didComplete = false;
  const outcome: RunOutcome = {};
  const base: RunBase = {
    ...claimed,
    origin,
    claim,
    replay,
    adapter,
    profile,
    channelMode,
    adminChat,
    signal,
    startedAt,
    telemetry,
    failureCorrelation,
    deferred,
  };
  try {
    const scope: RunScope = {
      ...base,
      // Include reservation-only progress so a failed post-call checkpoint cannot free the step slot.
      checkpointed: hasSimulationProgress(run.result) ? run.result : undefined,
      call: lazyModelCall(run.agentId, inference),
    };
    const { checkpointed } = scope;
    // A prior attempt already burned a paid step but failed to mark the run terminal — finalize
    // without calling the provider again.
    if (checkpointed?.error === PAID_STEP_BURN_MESSAGE) {
      outcome.statusMessage = 'paid-step-burn';
      await telemetry.withSpan(
        'orbit.runtime',
        {
          stage: 'main',
          agent_id: run.agentId,
          run_id: run.id,
          job_id: claim?.jobId,
          lifecycle: agent.lifecycle,
          outcome: 'paid-step-burn',
        },
        async () => {
          await retryableStore(() =>
            updateIfOwned(run.id, executionToken, {
              status: 'failed',
              finishedAt: new Date(),
              result: { ...checkpointed, pendingMemories: undefined, traceId: telemetry.traceId },
            }),
          );
        },
      );
      return;
    }

    const loaded = await loadRunContext(scope);
    if (!loaded) return;
    const context: RunContext = { ...scope, ...loaded };
    const resources = await prepareRunTools({
      agentId: run.agentId,
      policy: context.basePolicy,
      executionToken,
      signal,
      maxToolSteps: budgets.maxToolStepsPerRun,
    });
    try {
      const prepared: PreparedRun = {
        ...context,
        resources,
        ...(await prepareRunInputs({ ...context, resources })),
      };
      const gate = createModelGate(prepared);
      const result = await telemetry.inRunContext(() =>
        simulate(
          config.config,
          prepared.publicationInput,
          gate.callModel,
          checkpointRun(prepared),
          simulationOptions(prepared, gate.prepare),
        ),
      );
      didComplete = await finalizeRun(prepared, result, outcome);
    } finally {
      await resources.close();
    }
  } catch (error) {
    if (error === deferred) return;
    await recordRunFailure(base, error, outcome);
  } finally {
    await telemetry.finish(!didComplete, outcome.statusMessage);
  }
}

export async function processSimulationJob(
  payload: Record<string, unknown>,
  inference: (key: string) => ModelCall = openRouterInference,
  signal?: AbortSignal,
  claim?: SimulationJobClaim,
) {
  const runId = typeof payload.runId === 'string' ? payload.runId : null;
  if (!runId) throw new Error('simulation.run payload missing runId');
  const [run] = await db()
    .select({ origin: runs.origin, channel: runs.channel })
    .from(runs)
    .where(eq(runs.id, runId));
  if (!run) return;
  const expectedType = channelForRun(run)?.run.jobType ?? SIMULATION_JOB_TYPE;
  if (run.origin === 'replay' || (claim?.jobType ?? SIMULATION_JOB_TYPE) !== expectedType) {
    throw new Error(
      `${run.origin} runs must use ${run.origin === 'replay' ? 'evaluation.replay' : expectedType}`,
    );
  }
  await processSimulationRun(runId, inference, signal, claim, run.origin);
}

export async function processEmailDraftJob(
  payload: Record<string, unknown>,
  inference: (key: string) => ModelCall = openRouterInference,
  signal?: AbortSignal,
  claim?: SimulationJobClaim,
) {
  const runId = typeof payload.runId === 'string' ? payload.runId : null;
  if (!runId) throw new Error('email.draft payload missing runId');
  await processSimulationRun(runId, inference, signal, claim, 'email');
}

/** Process a run whose origin is already set (playground, email, or replay). */
export async function processSimulationRunForOrigin(
  runId: string,
  origin: typeof runs.$inferSelect.origin,
  inference: (key: string) => ModelCall = openRouterInference,
  signal?: AbortSignal,
  claim?: SimulationJobClaim,
  /** Supplies the case's drafting behavior and recall text without changing its safety origin. */
  replay?: ReplayOptions,
) {
  await processSimulationRun(runId, inference, signal, claim, origin, replay);
}
