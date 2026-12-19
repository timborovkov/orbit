import { and, eq, sql } from 'drizzle-orm';

import { isBudgetError } from '@/lib/budgets';
import { db } from '@/lib/db';
import { deadLetterJob } from '@/lib/queue/jobs';
import {
  isRetryableInfrastructureError,
  isUnrecoverablePaidStepFinalizationError,
  PAID_STEP_BURN_MESSAGE,
  RetryableInfrastructureError,
  UnrecoverablePaidStepFinalizationError,
} from '@/lib/runtime/errors';
import { finalizeExhaustedSimulationJob } from '@/lib/runtime/run/reconcile';
import type { RunBase, RunOutcome } from '@/lib/runtime/run/scope';
import { reportFailure } from '@/lib/runtime/telemetry';
import { runs } from '@/lib/schema';

/**
 * Record a failed run. Retryable infrastructure errors are rethrown so the job is
 * retried; a paid step is never redispatched without a durable burn marker.
 */
export async function recordRunFailure(state: RunBase, error: unknown, outcome: RunOutcome) {
  const { run, agent, executionToken, claim, telemetry, failureCorrelation } = state;
  // Leave the run non-terminal so a reclaimed job can resume after failJob retries.
  if (isRetryableInfrastructureError(error)) throw error;
  if (isUnrecoverablePaidStepFinalizationError(error)) {
    outcome.statusMessage = 'force-dead-letter';
    reportFailure('worker.dead_letter', failureCorrelation(), error);
    throw error;
  }
  if (
    !isBudgetError(error) &&
    !(error instanceof Error && error.message === PAID_STEP_BURN_MESSAGE)
  ) {
    reportFailure('worker.runtime', failureCorrelation(), error);
  }
  const fallback =
    'Unable to complete inference. Check the agent credential or OPENROUTER_API_KEY, server encryption key and provider availability, then try again.';
  let inspectable = fallback;
  let isBudget = false;
  if (isBudgetError(error)) {
    inspectable = error.message;
    isBudget = true;
    outcome.statusMessage = `budget:${error.kind}`;
  } else if (error instanceof Error && error.message === PAID_STEP_BURN_MESSAGE) {
    inspectable = PAID_STEP_BURN_MESSAGE;
    outcome.statusMessage = 'paid-step-burn';
  } else if (error instanceof Error && error.message === 'Missing OpenRouter credential') {
    inspectable =
      'No OpenRouter credential available. Save an agent key under Access or set OPENROUTER_API_KEY on the server.';
  }
  try {
    await db()
      .update(runs)
      .set({
        status: 'failed',
        finishedAt: new Date(),
        deferReason: isBudget ? inspectable : null,
        result: sql`jsonb_set(${runs.result}, '{error}', to_jsonb(${inspectable}::text))`,
      })
      .where(
        and(
          eq(runs.id, run.id),
          eq(runs.status, 'running'),
          eq(runs.executionToken, executionToken),
        ),
      );
  } catch {
    reportFailure('worker.settlement', failureCorrelation());
    // Paid-step burn: never ordinary-retry without a durable marker (redispatch risk).
    if (inspectable === PAID_STEP_BURN_MESSAGE) {
      try {
        await db()
          .update(runs)
          .set({
            result: sql`jsonb_set(
                coalesce(${runs.result}, '{"steps":[],"actions":[],"error":null}'::jsonb),
                '{error}',
                to_jsonb(${PAID_STEP_BURN_MESSAGE}::text)
              )`,
          })
          .where(
            and(
              eq(runs.id, run.id),
              eq(runs.status, 'running'),
              eq(runs.executionToken, executionToken),
            ),
          );
        throw new RetryableInfrastructureError(
          'Paid step burn finalization pending; will retry without redistributing the call.',
        );
      } catch (error) {
        if (isRetryableInfrastructureError(error)) throw error;
        if (claim) {
          try {
            const finalized = await telemetry.withSpan(
              'orbit.runtime',
              {
                stage: 'main',
                agent_id: run.agentId,
                run_id: run.id,
                job_id: claim.jobId,
                lifecycle: agent.lifecycle,
                outcome: 'force-dead-letter',
              },
              async () => {
                const dead = await deadLetterJob(
                  claim.jobId,
                  claim.workerId,
                  PAID_STEP_BURN_MESSAGE,
                  undefined,
                  claim.lease,
                );
                if (!dead) return false;
                await finalizeExhaustedSimulationJob({ runId: run.id }, PAID_STEP_BURN_MESSAGE);
                return true;
              },
            );
            if (!finalized) return;
            outcome.statusMessage = 'force-dead-letter';
            reportFailure('worker.dead_letter', failureCorrelation(), PAID_STEP_BURN_MESSAGE);
            return;
          } catch {
            reportFailure('worker.settlement', failureCorrelation());
          }
        }
        // Worker force-deads; do not Retryable-requeue without a burn marker.
        outcome.statusMessage = 'force-dead-letter';
        throw new UnrecoverablePaidStepFinalizationError();
      }
    }
    // Do not return successfully — that would complete the job while the run stays running.
    throw new RetryableInfrastructureError(
      'Failed to persist terminal simulation failure; will retry finalization.',
    );
  }
}
