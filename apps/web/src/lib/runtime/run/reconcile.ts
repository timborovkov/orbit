import { and, eq, inArray, sql } from 'drizzle-orm';

import { db } from '@/lib/db';
import { channelRunJobTypes } from '@/lib/runtime/channels/registry';
import { SIMULATION_JOB_TYPE } from '@/lib/runtime/simulation';
import { runs } from '@/lib/schema';

function exhaustedJobMessage(reason: string) {
  const detail = reason.trim().slice(0, 200);
  return detail
    ? `Job retries exhausted after repeated infrastructure failures (${detail}). Check database health and start a new run.`
    : 'Job retries exhausted after repeated infrastructure failures. Check database health and start a new run.';
}

/**
 * When the queue dead-letters a simulation job, clear any non-terminal run so it no
 * longer consumes concurrency and surfaces an inspectable failure.
 */
export async function finalizeExhaustedSimulationJob(
  payload: Record<string, unknown>,
  reason: string,
) {
  const runId = typeof payload.runId === 'string' ? payload.runId : null;
  if (!runId) return;
  const inspectable = exhaustedJobMessage(reason);
  await db()
    .update(runs)
    .set({
      status: 'failed',
      finishedAt: new Date(),
      deferReason: inspectable,
      result: sql`jsonb_set(coalesce(${runs.result}, '{"steps":[],"actions":[],"error":null}'::jsonb), '{error}', to_jsonb(${inspectable}::text))`,
    })
    .where(and(eq(runs.id, runId), inArray(runs.status, ['queued', 'running'])));
}

/**
 * Durable reconcile for dead simulation jobs whose onDeadLetter callback previously failed.
 * Idempotent: only touches queued/running runs linked to dead jobs.
 */
export async function finalizeOrphanedDeadSimulationRuns() {
  const inspectable = exhaustedJobMessage('reconciled after dead-letter callback failure');
  await db().execute(sql`
    UPDATE simulation_runs AS r
    SET
      status = 'failed',
      finished_at = now(),
      defer_reason = ${inspectable},
      result = jsonb_set(
        coalesce(r.result, '{"steps":[],"actions":[],"error":null}'::jsonb),
        '{error}',
        to_jsonb(${inspectable}::text)
      )
    FROM jobs AS j
    WHERE r.job_id = j.id
      AND j.status = 'dead'
      AND j.type IN (${sql.join(
        channelRunJobTypes(SIMULATION_JOB_TYPE).map((type) => sql`${type}`),
        sql`, `,
      )})
      AND r.status IN ('queued', 'running')
  `);
}

/**
 * Repair runs left `running` after their job was marked completed (e.g. terminal persistence
 * failed but the worker still acknowledged the claim). Idempotent.
 */
export async function finalizeOrphanedCompletedSimulationRuns() {
  const inspectable = exhaustedJobMessage(
    'reconciled after job completed without run finalization',
  );
  await db().execute(sql`
    UPDATE simulation_runs AS r
    SET
      status = 'failed',
      finished_at = now(),
      defer_reason = ${inspectable},
      result = jsonb_set(
        coalesce(r.result, '{"steps":[],"actions":[],"error":null}'::jsonb),
        '{error}',
        to_jsonb(${inspectable}::text)
      )
    FROM jobs AS j
    WHERE r.job_id = j.id
      AND j.status = 'completed'
      AND j.type IN (${sql.join(
        channelRunJobTypes(SIMULATION_JOB_TYPE).map((type) => sql`${type}`),
        sql`, `,
      )})
      AND r.status IN ('queued', 'running')
  `);
}

/** Periodic reconcile for orphaned simulation runs linked to finished jobs. */
export async function reconcileOrphanedSimulationRuns() {
  await finalizeOrphanedDeadSimulationRuns();
  await finalizeOrphanedCompletedSimulationRuns();
}
