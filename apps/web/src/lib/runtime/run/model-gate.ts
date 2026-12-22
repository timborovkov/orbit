import { and, eq, sql } from 'drizzle-orm';

import { BudgetError, checkRunDeadline, hasSpendCap, isBudgetError } from '@/lib/budgets';
import { db } from '@/lib/db';
import { reserveRequestQuota } from '@/lib/policy/gateway';
import { deferDiscoveryStage } from '@/lib/runtime/discovery-backoff';
import {
  isRetryableInfrastructureError,
  PaidStepUnpersistedError,
  PreDispatchInfrastructureError,
  retryableStore,
} from '@/lib/runtime/errors';
import type { ModelCallRecord } from '@/lib/runtime/model-profiles';
import { RateLimitedInference, RejectedInference, settleRejection } from '@/lib/runtime/openrouter';
import { resolveOpenRouterApiKey } from '@/lib/runtime/openrouter-key';
import { upstreamProvider } from '@/lib/runtime/openrouter-routing';
import {
  assertOwned,
  clearRejectedDispatchIfOwned,
  markStageDispatchedIfOwned,
} from '@/lib/runtime/run/ownership';
import type { PreparedRun } from '@/lib/runtime/run/scope';
import { type ModelCall } from '@/lib/runtime/simulation';
import type { SimulateOptions, SimulationResult } from '@/lib/runtime/simulation';
import { reportFailure } from '@/lib/runtime/telemetry';
import { modelToolStage } from '@/lib/runtime/tool-context';
import { credentials, runs } from '@/lib/schema';

/**
 * Resolve the agent credential and build inference only when a model call needs it.
 * Reviewed resumes with both stages already checkpointed must not need OpenRouter.
 */
export function lazyModelCall(agentId: string, inference: (key: string) => ModelCall) {
  let resolvedCall: ReturnType<typeof inference> | undefined;
  const ensureCall = async () => {
    if (resolvedCall) return resolvedCall;
    const credential = (
      await db().select().from(credentials).where(eq(credentials.agentId, agentId))
    ).at(0);
    // Agent key → OPENROUTER_API_KEY → inspectable failure. Same path for web and worker.
    const { apiKey } = resolveOpenRouterApiKey(agentId, credential?.encryptedKey);
    resolvedCall = inference(apiKey);
    return resolvedCall;
  };
  const call: ModelCall = Object.assign(
    async (request: Parameters<ModelCall>[0]) => (await ensureCall())(request),
    {
      quote: async (model: string, signal: AbortSignal, options?: { requireTools?: boolean }) => {
        const resolved = await ensureCall();
        return resolved.quote?.(model, signal, options);
      },
    },
  );
  return call;
}

/** Refusals one stage may collect before it fails, so a request nobody accepts cannot try them all. */
const maxRejectedProviders = 3;

/**
 * Quote, reserve, dispatch and settle each paid model stage. The quote and
 * reservation from `prepare` are consumed by the following `callModel`.
 */
export function createModelGate(state: PreparedRun) {
  const {
    run,
    agent,
    budgets,
    executionToken,
    limitedProviders,
    origin,
    claim,
    adapter,
    adminChat,
    signal,
    startedAt,
    telemetry,
    failureCorrelation,
    deferred,
    call,
  } = state;
  let settle!: ((billedMicros: number, actualProviderCalls?: number) => Promise<void>) & {
    reservedMicros?: bigint;
  };
  let quote: Awaited<ReturnType<NonNullable<typeof call.quote>>> | undefined;
  let progress: SimulationResult | undefined;
  const rejectedProviders = new Set<string>();
  const quoteRequest = async (request: Parameters<ModelCall>[0]) =>
    hasSpendCap(budgets) || request.images?.length
      ? await call.quote?.(request.model, request.signal, {
          throttledProviders: [
            ...limitedProviders.filter((provider) => !rejectedProviders.has(provider)),
            ...rejectedProviders,
          ],
          requireTools: Boolean(request.tools && Object.keys(request.tools).length),
          plannerLoop: request.plannerLoop,
          imageCount: request.images?.length,
          profile: request.profile,
        })
      : undefined;
  const reserve = async (request: Parameters<ModelCall>[0], next: typeof quote) => {
    const stage = request.stage === 'main' ? 'main' : 'evaluator';
    const hasTools = Boolean(request.tools && Object.keys(request.tools).length);
    // Match openRouterInference stopWhen: structured output + room for tool steps.
    const providerCalls = hasTools ? (request.maxToolSteps ?? budgets.maxToolStepsPerRun) + 1 : 1;
    const upperBound = next ? next.upperBoundMicros * providerCalls : undefined;
    const reserved = await reserveRequestQuota(run.agentId, upperBound, {
      runId: run.id,
      token: executionToken,
      signal: request.signal,
      stage,
      providerCalls,
    });
    quote = next;
    settle = reserved;
    if (reserved.reservation && progress) {
      const others = progress.quotaReservations?.filter((entry) => entry.stage !== stage) ?? [];
      progress.quotaReservations = [...others, reserved.reservation];
    }
  };
  /**
   * The pinned endpoint refused the first generation, so nothing was billed and no tool ran.
   * Move the existing reservation to another provider. False leaves the rejection to the caller.
   */
  const switchProvider = async (request: Parameters<ModelCall>[0], stage: 'evaluator' | 'main') => {
    if (!quote) return false;
    rejectedProviders.add(upstreamProvider(quote.endpoint));
    if (rejectedProviders.size >= maxRejectedProviders) return false;
    const next = await quoteRequest(request);
    if (!next || rejectedProviders.has(upstreamProvider(next.endpoint))) return false;
    // The caller still has to release the unbilled reservation.
    if (request.signal.aborted) return false;
    if (
      !(await retryableStore(() => clearRejectedDispatchIfOwned(run.id, executionToken, stage)))
    ) {
      throw new BudgetError('cancelled');
    }
    try {
      await reserve(request, next);
    } catch (error) {
      // The remaining providers do not fit the budget. Report the rejection and release the hold.
      if (isBudgetError(error) && error.kind !== 'cancelled') return false;
      throw error;
    }
    return true;
  };
  const callModel: ModelCall = async (request) => {
    const stage = request.stage === 'main' ? 'main' : 'evaluator';
    const dispatch = { recorded: false };
    const record: Omit<ModelCallRecord, 'generation'> | undefined = request.profile && {
      channel: origin === 'playground' ? null : (adapter?.id ?? null),
      configurationId: run.configurationId,
      stage,
      profile: request.profile,
    };
    const dispatchModel = (): ReturnType<ModelCall> =>
      modelToolStage
        .run(stage, () =>
          telemetry.callModel(call, {
            ...request,
            quote,
            onAnswerPreview: adminChat
              ? async (answer) => {
                  // A lost preview must not fail or redispatch a paid generation.
                  try {
                    await db()
                      .update(runs)
                      .set({
                        result: sql`jsonb_set(${runs.result}, '{answerPreview}', to_jsonb(${answer}::text))`,
                      })
                      .where(
                        and(
                          eq(runs.id, run.id),
                          eq(runs.status, 'running'),
                          eq(runs.executionToken, executionToken),
                        ),
                      );
                  } catch {
                    // The final result uses the normal durable checkpoint and settlement path.
                  }
                }
              : undefined,
            beforeProviderCall: async (stepNumber) => {
              if (request.signal.aborted) throw new BudgetError('cancelled');
              const marked = await retryableStore(() =>
                markStageDispatchedIfOwned(run.id, executionToken, stage, stepNumber + 1, record),
              );
              if (!marked.length) throw new BudgetError('cancelled');
              dispatch.recorded = true;
            },
          }),
        )
        .catch(async (error: unknown) => {
          if (
            error instanceof RateLimitedInference &&
            error.attemptedCalls === 1 &&
            origin === 'discovery' &&
            claim
          ) {
            await deferDiscoveryStage(
              run.agentId,
              run.id,
              executionToken,
              claim,
              error,
              budgets.runDeadlineSeconds,
              stage,
              quote?.endpoint,
            );
            throw deferred;
          }
          if (
            error instanceof RejectedInference &&
            !(error instanceof RateLimitedInference) &&
            error.attemptedCalls === 1 &&
            (await switchProvider(request, stage))
          ) {
            dispatch.recorded = false;
            return dispatchModel();
          }
          return settleRejection(error, settle);
        });
    const response = await dispatchModel();
    // Persist the dispatch burn before assertOwned / settlement. A Retryable blip after
    // a paid return must not requeue with only a pending reservation (double-spend).
    // Injected inference implementations can omit the per-request hook.
    if (!dispatch.recorded)
      await telemetry.withSpan(
        'orbit.runtime',
        {
          stage,
          agent_id: run.agentId,
          run_id: run.id,
          job_id: claim?.jobId,
          lifecycle: agent.lifecycle,
        },
        async () => {
          try {
            const marked = await retryableStore(() =>
              markStageDispatchedIfOwned(run.id, executionToken, stage, undefined, record),
            );
            if (!marked.length) throw new BudgetError('cancelled');
          } catch (error) {
            if (isBudgetError(error)) throw error;
            if (isRetryableInfrastructureError(error)) {
              throw new PaidStepUnpersistedError(stage);
            }
            throw error;
          }
        },
      );
    // Settle spend when priced; always pass actual provider calls so unused
    // request slots from a conservative tool-loop reservation are released.
    try {
      const billed =
        response.costMicros ??
        (quote && response.providerCalls
          ? quote.upperBoundMicros * response.providerCalls
          : Number(settle.reservedMicros ?? 0));
      await settle(billed, response.providerCalls ?? 1);
    } catch {
      reportFailure('worker.settlement', failureCorrelation({ stage }));
      console.warn('OpenRouter cost settlement failed', { runId: run.id });
    }
    if (checkRunDeadline(startedAt, new Date(), budgets)) {
      throw new BudgetError('run-deadline');
    }
    try {
      signal.throwIfAborted();
    } catch {
      throw new BudgetError('cancelled');
    }
    await assertOwned(run.id, executionToken);
    return response;
  };
  const prepare: NonNullable<SimulateOptions['prepare']> = async (request, partial) => {
    try {
      await telemetry.withSpan(
        'orbit.budget',
        {
          stage: request.stage ?? 'main',
          agent_id: run.agentId,
          run_id: run.id,
          job_id: claim?.jobId,
          lifecycle: agent.lifecycle,
        },
        async () => {
          if (checkRunDeadline(startedAt, new Date(), budgets)) {
            throw new BudgetError('run-deadline');
          }
          try {
            signal.throwIfAborted();
          } catch {
            throw new BudgetError('cancelled');
          }
          progress = partial;
          // Stages can use different models and schemas, so a refusal says nothing about the next one.
          rejectedProviders.clear();
          await reserve(request, await quoteRequest(request));
          await assertOwned(run.id, executionToken);
          if (request.signal.aborted) throw new BudgetError('cancelled');
        },
      );
    } catch (error) {
      // Quota/store faults here never reached the provider — mark so simulate can
      // release the step reservation and let the queue retry the stage.
      if (isBudgetError(error)) throw error;
      if (isRetryableInfrastructureError(error)) {
        throw new PreDispatchInfrastructureError(error.message);
      }
      throw error;
    }
  };
  return { callModel, prepare };
}
