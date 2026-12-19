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
import { RateLimitedInference, settleRateLimit } from '@/lib/runtime/openrouter';
import { resolveOpenRouterApiKey } from '@/lib/runtime/openrouter-key';
import { assertOwned, markStageDispatchedIfOwned } from '@/lib/runtime/run/ownership';
import type { PreparedRun } from '@/lib/runtime/run/scope';
import { type ModelCall } from '@/lib/runtime/simulation';
import type { SimulateOptions } from '@/lib/runtime/simulation';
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
  const callModel: ModelCall = async (request) => {
    const stage = request.stage === 'main' ? 'main' : 'evaluator';
    const dispatch = { recorded: false };
    const record: Omit<ModelCallRecord, 'generation'> | undefined = request.profile && {
      channel: origin === 'playground' ? null : (adapter?.id ?? null),
      configurationId: run.configurationId,
      stage,
      profile: request.profile,
    };
    const response = await modelToolStage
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
        return settleRateLimit(error, settle);
      });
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
          const stage = request.stage === 'main' ? 'main' : 'evaluator';
          const hasTools = Boolean(request.tools && Object.keys(request.tools).length);
          quote =
            hasSpendCap(budgets) || request.images?.length
              ? await call.quote?.(request.model, request.signal, {
                  throttledProviders: limitedProviders,
                  requireTools: hasTools,
                  plannerLoop: request.plannerLoop,
                  imageCount: request.images?.length,
                  profile: request.profile,
                })
              : undefined;
          // Match openRouterInference stopWhen: structured output + room for tool steps.
          const providerCalls = hasTools
            ? (request.maxToolSteps ?? budgets.maxToolStepsPerRun) + 1
            : 1;
          const upperBound =
            quote?.upperBoundMicros !== undefined
              ? quote.upperBoundMicros * providerCalls
              : undefined;
          const reserved = await reserveRequestQuota(run.agentId, upperBound, {
            runId: run.id,
            token: executionToken,
            signal: request.signal,
            stage,
            providerCalls,
          });
          settle = reserved;
          if (reserved.reservation) {
            const others =
              partial.quotaReservations?.filter((entry) => entry.stage !== stage) ?? [];
            partial.quotaReservations = [...others, reserved.reservation];
          }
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
