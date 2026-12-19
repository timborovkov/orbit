import { randomUUID } from 'node:crypto';

import { and, eq } from 'drizzle-orm';

import { budgetViolationMessage, parseBudgets } from '@/lib/budgets';
import { db } from '@/lib/db';
import { activeJobClaim, releaseClaim } from '@/lib/queue/jobs';
import type { JobClaimIdentity } from '@/lib/queue/types';
import { channelForRun } from '@/lib/runtime/channels/registry';
import { throttledProviders } from '@/lib/runtime/openrouter-routing';
import { SIMULATION_JOB_TYPE } from '@/lib/runtime/simulation';
import { agents, configurations, jobs, runs } from '@/lib/schema';

export interface SimulationJobClaim {
  jobId: string;
  workerId: string;
  lease?: JobClaimIdentity;
  /** When set, claim validation uses this job type instead of deriving it from origin. */
  jobType?: string;
}

/** Lock the agent, prove the job claim and rotate the run's execution token. */
export async function claimRun(
  runId: string,
  origin: typeof runs.$inferSelect.origin,
  claim?: SimulationJobClaim,
) {
  return db().transaction(async (tx) => {
    // Peek without locking so we can take the agent lock before the run lock
    // (same order as enqueueSimulation and persistLifecycle) and avoid deadlocks.
    const peek = (await tx.select().from(runs).where(eq(runs.id, runId))).at(0);
    if (peek?.origin !== origin) return null;
    if (peek.status === 'completed' || peek.status === 'failed' || peek.status === 'interrupted') {
      return { skip: true as const, run: peek };
    }
    // awaiting_approval is only reclaimable when a resume job re-enqueues work.

    const agent = (
      await tx.select().from(agents).where(eq(agents.id, peek.agentId)).for('update')
    ).at(0);
    if (!agent) return null;

    // When invoked from the queue worker, prove this claim still owns the job before
    // rotating the execution token. Lock order: agent → job → run (matches pause/stop).
    let limitedProviders: string[] = [];
    if (claim) {
      if (peek.jobId && peek.jobId !== claim.jobId) {
        return { skip: true as const, run: peek };
      }
      const expectedType = claim.jobType ?? channelForRun(peek)?.run.jobType ?? SIMULATION_JOB_TYPE;
      const jobRow = (
        await tx
          .select({ id: jobs.id, payload: jobs.payload })
          .from(jobs)
          .where(
            and(
              activeJobClaim(claim.jobId, claim.workerId, claim.lease),
              eq(jobs.type, expectedType),
            ),
          )
          .for('update')
      ).at(0);
      if (!jobRow) return { skip: true as const, run: peek };
      limitedProviders = throttledProviders(jobRow.payload);
    }

    const run = (await tx.select().from(runs).where(eq(runs.id, runId)).for('update')).at(0);
    if (!run) return null;
    if (
      run.status === 'completed' ||
      run.status === 'failed' ||
      run.status === 'interrupted' ||
      run.status === 'awaiting_approval'
    ) {
      // awaiting_approval is only resumed after review flips the run back to queued.
      return { skip: true as const, run };
    }
    // Queued claims (first start and post-approval resumes) refresh the deadline below.
    // Only interrupt mid-flight running work whose wall clock already expired.
    // awaiting_approval is skipped earlier and waits on reviewExpiresAt instead.
    if (run.status !== 'queued' && run.expiresAt < new Date()) {
      const deferReason = budgetViolationMessage('run-deadline');
      await tx
        .update(runs)
        .set({ status: 'interrupted', finishedAt: new Date(), deferReason })
        .where(eq(runs.id, run.id));
      return { skip: true as const, run: { ...run, status: 'interrupted' as const, deferReason } };
    }

    if (
      claim &&
      origin === 'discovery' &&
      run.status === 'queued' &&
      agent.discoveryModelRetryAt &&
      agent.discoveryModelRetryAt > new Date()
    ) {
      if (
        await releaseClaim(
          claim.jobId,
          claim.workerId,
          tx,
          agent.discoveryModelRetryAt,
          claim.lease,
        )
      ) {
        await tx
          .update(runs)
          .set({
            expiresAt: new Date(
              agent.discoveryModelRetryAt.getTime() +
                parseBudgets(agent.budgets).runDeadlineSeconds * 1000,
            ),
          })
          .where(eq(runs.id, run.id));
      }
      return { skip: true as const, run };
    }
    const budgets = parseBudgets(agent.budgets);
    const config = (
      await tx
        .select()
        .from(configurations)
        .where(
          and(eq(configurations.id, run.configurationId), eq(configurations.agentId, run.agentId)),
        )
    ).at(0);
    if (!config) return null;
    const executionToken = randomUUID();
    // First claim and approval resumes (queued) start a fresh deadline; running retries keep it.
    const expiresAt =
      run.status === 'queued'
        ? new Date(Date.now() + budgets.runDeadlineSeconds * 1000)
        : run.expiresAt;
    await tx
      .update(runs)
      .set({
        status: 'running',
        executionToken,
        expiresAt,
        deferReason: null,
      })
      .where(eq(runs.id, run.id));
    return {
      skip: false as const,
      limitedProviders,
      run: { ...run, status: 'running' as const, expiresAt },
      agent,
      config,
      budgets,
      executionToken,
      expiresAt,
    };
  });
}

export type ClaimedRun = Extract<
  NonNullable<Awaited<ReturnType<typeof claimRun>>>,
  { skip: false }
>;
