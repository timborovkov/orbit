import { and, eq, inArray } from 'drizzle-orm';

import { isTrustedBudgetMessage } from '@/lib/budgets';
import { db, type Tx } from '@/lib/db';
import { completeJob } from '@/lib/queue/jobs';
import { lockApprovalAgent, settleApprovalRun } from '@/lib/runtime/approval-work';
import {
  isRetryableInfrastructureError,
  PAID_STEP_BURN_MESSAGE,
  RetryableInfrastructureError,
  retryableStore,
} from '@/lib/runtime/errors';
import { finalizeCommitmentDraft } from '@/lib/runtime/follow-ups/process';
import { captureRunMemories } from '@/lib/runtime/memory/store';
import { type MemoryCandidate } from '@/lib/runtime/memory/types';
import type { SimulationJobClaim } from '@/lib/runtime/run/claim';
import { updateIfOwned } from '@/lib/runtime/run/ownership';
import type { PreparedRun, RunOutcome } from '@/lib/runtime/run/scope';
import type { simulate } from '@/lib/runtime/simulation';
import { type SimulationResult } from '@/lib/runtime/simulation';
import { reportFailure } from '@/lib/runtime/telemetry';
import { actionIntents, type ApprovalOnReject, jobs, runs } from '@/lib/schema';

/**
 * Attribute resources, run the channel completion hook and make the run terminal
 * (or awaiting approval). Returns true only when the run completed without error.
 */
export async function finalizeRun(
  state: PreparedRun,
  result: Awaited<ReturnType<typeof simulate>>,
  outcome: RunOutcome,
): Promise<boolean> {
  const {
    run,
    config,
    executionToken,
    origin,
    claim,
    profile,
    channelMode,
    adminChat,
    telemetry,
    failureCorrelation,
    checkpointed,
    isFollowUpDraft,
    resources,
  } = state;
  // Preserve checkpointed attribution only when main was already paid; otherwise use
  // the resources that actually fed this attempt's main inference.
  const mainWasCheckpointed = checkpointed?.steps.some((step) => step.stage === 'main');
  if (mainWasCheckpointed && result.skillVersions?.length) {
    for (const entry of result.skillVersions) {
      const live = resources.skillVersions.find(
        (row) => row.skillId === entry.skillId && row.version === entry.version,
      );
      if (live?.loaded) entry.loaded = true;
    }
  } else {
    result.skillVersions = resources.skillVersions;
  }
  result.mcpConnections =
    mainWasCheckpointed && result.mcpConnections?.length
      ? result.mcpConnections
      : resources.mcpConnections;
  result.toolCalls = resources.toolCalls;

  if (result.error && isTrustedBudgetMessage(result.error)) outcome.statusMessage = result.error;
  else if (result.error === PAID_STEP_BURN_MESSAGE) outcome.statusMessage = 'paid-step-burn';
  try {
    const { pendingMemories, ...completedResult } = result;
    const traceResult = { ...completedResult, traceId: telemetry.traceId };
    // Adapter completion is idempotent and occurs before the run becomes terminal.
    if (!isFollowUpDraft && origin !== 'replay' && profile?.complete && !result.error) {
      const complete = profile.complete;
      await retryableStore(() =>
        complete({
          agentId: run.agentId,
          runId: run.id,
          actor: run.actor,
          result: traceResult,
        }),
      );
    }
    const owned = await retryableStore(() => {
      if (isFollowUpDraft) {
        return db().transaction(async (tx) => {
          const active = await finalizeCommitmentDraft(tx, run, executionToken, traceResult, claim);
          if (!active) return [];
          return updateIfOwned(
            run.id,
            executionToken,
            {
              status: result.error ? 'failed' : 'completed',
              finishedAt: new Date(),
              result: traceResult,
              deferReason: isTrustedBudgetMessage(result.error ?? '') ? result.error : null,
            },
            tx,
          );
        });
      }
      return result.error
        ? updateIfOwned(run.id, executionToken, {
            status: 'failed',
            finishedAt: new Date(),
            result: traceResult,
            deferReason: isTrustedBudgetMessage(result.error) ? result.error : null,
          })
        : adminChat || channelMode === 'draft'
          ? completeSimulation(run, executionToken, traceResult, pendingMemories)
          : finishSimulationWithApprovals(
              run,
              executionToken,
              traceResult,
              config.approvalSettings?.approvalOnReject,
              pendingMemories,
              claim,
            );
    });
    if (!owned.length) return false;
  } catch (error) {
    // Paid-step burn: never complete the job while the run is still running. Persist the burn
    // markers when possible, then Retryable so the queue retries finalization only (simulate
    // will refuse to redispatch once dispatchedStages/error are durable).
    if (isRetryableInfrastructureError(error) && result.error === PAID_STEP_BURN_MESSAGE) {
      const burned: SimulationResult = {
        ...result,
        pendingMemories: undefined,
        traceId: telemetry.traceId,
        error: PAID_STEP_BURN_MESSAGE,
      };
      try {
        await db()
          .update(runs)
          .set({
            status: 'failed',
            finishedAt: new Date(),
            result: burned,
          })
          .where(
            and(
              eq(runs.id, run.id),
              eq(runs.status, 'running'),
              eq(runs.executionToken, executionToken),
            ),
          );
        return false;
      } catch {
        try {
          // Burn markers must be durable before an ordinary queue retry, or the next
          // attempt would redispatch the paid stage.
          await db()
            .update(runs)
            .set({ result: burned })
            .where(
              and(
                eq(runs.id, run.id),
                eq(runs.status, 'running'),
                eq(runs.executionToken, executionToken),
              ),
            );
        } catch {
          reportFailure('worker.settlement', failureCorrelation());
          // Not durable — do not Retryable-requeue (that would redispatch). Fall through to
          // the non-retryable failure path which best-effort marks the run failed.
          throw new Error(PAID_STEP_BURN_MESSAGE);
        }
        throw new RetryableInfrastructureError(
          'Paid step burn finalization pending; will retry without redistributing the call.',
        );
      }
    }
    throw error;
  }
  return !result.error;
}

async function completeSimulation(
  run: typeof runs.$inferSelect,
  executionToken: string,
  result: SimulationResult,
  candidates?: MemoryCandidate[],
  transaction?: Tx,
) {
  const values = {
    status: 'completed' as const,
    finishedAt: new Date(),
    result,
    deferReason: null,
  };
  if (!candidates?.length) return updateIfOwned(run.id, executionToken, values, transaction);
  const complete = async (tx: Tx) => {
    await captureRunMemories(tx, run, executionToken, candidates);
    return updateIfOwned(run.id, executionToken, values, tx);
  };
  if (transaction) return complete(transaction);
  return db().transaction(async (tx) => {
    if (!(await lockApprovalAgent(tx, run.agentId))) return [];
    return complete(tx);
  });
}

async function finishSimulationWithApprovals(
  run: typeof runs.$inferSelect,
  executionToken: string,
  result: SimulationResult,
  onReject: ApprovalOnReject | undefined,
  candidates: MemoryCandidate[] | undefined,
  claim?: SimulationJobClaim,
) {
  return db().transaction(async (tx) => {
    const agent = await lockApprovalAgent(tx, run.agentId);
    if (!agent) return [];
    const reviewStatuses =
      (onReject ?? agent.approvalOnReject) === 'end'
        ? (['pending', 'rejected'] as const)
        : (['pending'] as const);
    const review = (
      await tx
        .select({ id: actionIntents.id })
        .from(actionIntents)
        .where(
          and(
            eq(actionIntents.runId, run.id),
            inArray(actionIntents.reviewStatus, [...reviewStatuses]),
          ),
        )
        .limit(1)
    ).at(0);

    if (!review && !result.actions.some((action) => action.policy === 'needs-approval')) {
      return completeSimulation(run, executionToken, result, candidates, tx);
    }

    if (run.jobId) {
      const job = (
        await tx
          .select({ status: jobs.status, claimedBy: jobs.claimedBy })
          .from(jobs)
          .where(eq(jobs.id, run.jobId))
          .for('update')
      ).at(0);
      const ownsJob = claim
        ? claim.jobId === run.jobId && job?.status === 'claimed' && job.claimedBy === claim.workerId
        : job?.status === 'pending';
      if (!ownsJob) return [];
    }
    await captureRunMemories(tx, run, executionToken, candidates);
    const owned = await updateIfOwned(
      run.id,
      executionToken,
      {
        status: 'awaiting_approval',
        finishedAt: null,
        result,
        deferReason: 'Awaiting administrator approval.',
      },
      tx,
    );
    if (!owned.length) return owned;

    if (run.jobId && claim) {
      await completeJob(run.jobId, claim.workerId, tx, claim.lease);
    } else if (run.jobId) {
      const now = new Date();
      await tx
        .update(jobs)
        .set({ status: 'completed', finishedAt: now, updatedAt: now })
        .where(eq(jobs.id, run.jobId));
    }
    await settleApprovalRun(tx, agent, run.id, run.actor);
    return owned;
  });
}
