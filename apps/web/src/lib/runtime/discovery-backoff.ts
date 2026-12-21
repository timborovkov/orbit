import { and, eq, sql } from 'drizzle-orm';

import { BudgetError } from '@/lib/budgets';
import { db } from '@/lib/db';
import { recordRequestUsage } from '@/lib/policy/gateway';
import { releaseClaim } from '@/lib/queue/jobs';
import type { RateLimitedInference } from '@/lib/runtime/openrouter';
import { throttledProviders } from '@/lib/runtime/openrouter-routing';
import type { SimulationJobClaim } from '@/lib/runtime/run/claim';
import { agents, jobs, runs } from '@/lib/schema';

function discoveryRetryAt(header: string | undefined, failures: number, now = Date.now()) {
  const hint = header && (/^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header));
  const delay = Math.min(3600, 60 * 2 ** Math.min(failures, 6)) * 1000;
  return new Date(
    Math.max(
      now + delay,
      typeof hint === 'number' && Number.isFinite(hint) && hint <= 8.64e15 ? hint : 0,
    ),
  );
}

/** Only a confirmed first-generation rejection can be retried without replaying tool effects. */
export async function deferDiscoveryStage(
  agentId: string,
  runId: string,
  token: string,
  claim: SimulationJobClaim,
  error: RateLimitedInference,
  deadlineSeconds: number,
  stage: 'evaluator' | 'main',
  endpoint?: string,
) {
  await db().transaction(async (tx) => {
    const [agent] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.id, agentId))
      .for('update');
    if (!agent) throw new BudgetError('cancelled');
    const [job] = await tx
      .select({ id: jobs.id, payload: jobs.payload })
      .from(jobs)
      .where(eq(jobs.id, claim.jobId))
      .for('update');
    if (!job) throw new BudgetError('cancelled');
    const [run] = await tx
      .select({ result: runs.result })
      .from(runs)
      .where(
        and(
          eq(runs.jobId, job.id),
          eq(runs.id, runId),
          eq(runs.status, 'running'),
          eq(runs.executionToken, token),
        ),
      )
      .for('update');
    const result = run?.result;
    const reservation = result?.quotaReservations?.find((r) => r.stage === stage);
    if (!result || !reservation || result.providerDispatches?.[stage] !== 1)
      throw new BudgetError('cancelled');
    const failures = Number(job.payload.evaluatorRateLimits ?? 0);
    const retryAt = discoveryRetryAt(error.retryAfter, failures);
    if (!(await releaseClaim(claim.jobId, claim.workerId, tx, retryAt, claim.lease)))
      throw new BudgetError('cancelled');
    await recordRequestUsage(
      tx,
      agentId,
      reservation.periodStart,
      -BigInt(reservation.reservedMicros),
      -(reservation.reservedRequests ?? 1),
    );
    delete result.providerDispatches[stage];
    result.dispatchedStages = result.dispatchedStages?.filter((entry) => entry !== stage);
    result.reservedStages = result.reservedStages?.filter((entry) => entry !== stage);
    result.quotaReservations = result.quotaReservations?.filter((r) => r.stage !== stage);
    await tx
      .update(runs)
      .set({
        result,
        status: 'queued',
        executionToken: null,
        expiresAt: new Date(retryAt.getTime() + deadlineSeconds * 1000),
        deferReason: error.message,
      })
      .where(eq(runs.id, runId));
    await tx
      .update(jobs)
      .set({
        payload: {
          ...job.payload,
          evaluatorRateLimits: failures + 1,
          throttledProviders: throttledProviders(job.payload),
          throttledEndpoint: endpoint,
        },
      })
      .where(eq(jobs.id, claim.jobId));
    await tx
      .update(agents)
      .set({
        discoveryModelRetryAt: sql`greatest(${agents.discoveryModelRetryAt}, ${retryAt.toISOString()}::timestamptz)`,
      })
      .where(eq(agents.id, agentId));
  });
}
