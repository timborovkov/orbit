// Run writes fenced by the execution token, so a reclaimed run cannot be overwritten by a stale worker.
import { and, eq, sql } from 'drizzle-orm';

import { BudgetError } from '@/lib/budgets';
import { db, type Tx } from '@/lib/db';
import { retryableStore } from '@/lib/runtime/errors';
import type { ModelCallRecord } from '@/lib/runtime/model-profiles';
import { type SimulationResult } from '@/lib/runtime/simulation';
import { runs } from '@/lib/schema';

/**
 * Persist run mutations only while this claim still owns the execution token.
 * A later reclaim rotates the token so stale workers cannot overwrite progress.
 */
function mergeQuotaReservations(
  existing: SimulationResult['quotaReservations'],
  incoming: SimulationResult['quotaReservations'],
): SimulationResult['quotaReservations'] {
  if (!existing?.length && !incoming?.length) return incoming ?? existing;
  const byStage = new Map<
    'evaluator' | 'main',
    NonNullable<SimulationResult['quotaReservations']>[number]
  >();
  for (const entry of existing ?? []) byStage.set(entry.stage, entry);
  for (const entry of incoming ?? []) byStage.set(entry.stage, entry);
  return [...byStage.values()];
}

export async function updateIfOwned(
  runId: string,
  executionToken: string,
  values: Partial<typeof runs.$inferInsert> & { result?: SimulationResult },
  transaction?: Tx,
) {
  const incoming = values.result;
  if (!incoming) {
    return await (transaction ?? db())
      .update(runs)
      .set(values)
      .where(
        and(
          eq(runs.id, runId),
          eq(runs.status, 'running'),
          eq(runs.executionToken, executionToken),
        ),
      )
      .returning({ id: runs.id });
  }
  // Preserve per-stage quota rows written by reserveRequestQuota so simulate checkpoints
  // cannot wipe idempotency keys that retries must reuse.
  const write = async (tx: Tx) => {
    const current = (
      await tx
        .select({ id: runs.id, result: runs.result })
        .from(runs)
        .where(
          and(
            eq(runs.id, runId),
            eq(runs.status, 'running'),
            eq(runs.executionToken, executionToken),
          ),
        )
        .for('update')
    ).at(0);
    if (!current) return [];
    const result: SimulationResult = {
      ...incoming,
      dispatchedStages: current.result.dispatchedStages?.length
        ? [...new Set([...current.result.dispatchedStages, ...(incoming.dispatchedStages ?? [])])]
        : incoming.dispatchedStages,
      modelCalls: current.result.modelCalls ?? incoming.modelCalls,
      providerDispatches: current.result.providerDispatches ?? incoming.providerDispatches,
      quotaReservations: mergeQuotaReservations(
        current.result.quotaReservations,
        incoming.quotaReservations,
      ),
    };
    return await tx
      .update(runs)
      .set({ ...values, result })
      .where(
        and(
          eq(runs.id, runId),
          eq(runs.status, 'running'),
          eq(runs.executionToken, executionToken),
        ),
      )
      .returning({ id: runs.id });
  };
  return transaction ? write(transaction) : db().transaction(write);
}

/** Abort this claim when another worker has rotated the execution token. */
export async function assertOwned(runId: string, executionToken: string) {
  const row = await retryableStore(async () =>
    (
      await db()
        .select({ id: runs.id })
        .from(runs)
        .where(
          and(
            eq(runs.id, runId),
            eq(runs.status, 'running'),
            eq(runs.executionToken, executionToken),
          ),
        )
        .limit(1)
    ).at(0),
  );
  if (!row) throw new BudgetError('cancelled');
}

/**
 * Record a generation before dispatch so another claim cannot replay it against
 * the same reservation. A request whose outcome is unknown keeps its reservation.
 */
export async function markStageDispatchedIfOwned(
  runId: string,
  executionToken: string,
  stage: 'evaluator' | 'main',
  generation?: number,
  record?: Omit<ModelCallRecord, 'generation'>,
) {
  return await db().transaction(async (tx) => {
    const current = (
      await tx
        .select({ id: runs.id, result: runs.result })
        .from(runs)
        .where(
          and(
            eq(runs.id, runId),
            eq(runs.status, 'running'),
            eq(runs.executionToken, executionToken),
            sql`${runs.expiresAt} > now()`,
          ),
        )
        .for('update')
    ).at(0);
    if (!current) return [];
    const dispatchedStages = [...new Set([...(current.result.dispatchedStages ?? []), stage])];
    const providerDispatches = current.result.providerDispatches;
    if (generation !== undefined) {
      const reservation = current.result.quotaReservations?.find((entry) => entry.stage === stage);
      if (
        !reservation ||
        generation > (reservation.reservedRequests ?? 1) ||
        generation !== (providerDispatches?.[stage] ?? 0) + 1
      ) {
        throw new BudgetError('cancelled');
      }
    }
    return await tx
      .update(runs)
      .set({
        result: {
          ...current.result,
          dispatchedStages,
          modelCalls: record
            ? [...(current.result.modelCalls ?? []), { ...record, generation: generation ?? 1 }]
            : current.result.modelCalls,
          providerDispatches:
            generation === undefined
              ? providerDispatches
              : { ...providerDispatches, [stage]: generation },
        },
      })
      .where(
        and(
          eq(runs.id, runId),
          eq(runs.status, 'running'),
          eq(runs.executionToken, executionToken),
        ),
      )
      .returning({ id: runs.id });
  });
}

/**
 * Undo the marker for a first generation the provider refused. The reservation stays in place,
 * so the replacement dispatch reuses it instead of reserving twice.
 */
export async function clearRejectedDispatchIfOwned(
  runId: string,
  executionToken: string,
  stage: 'evaluator' | 'main',
) {
  return await db().transaction(async (tx) => {
    const owned = and(
      eq(runs.id, runId),
      eq(runs.status, 'running'),
      eq(runs.executionToken, executionToken),
    );
    const [current] = await tx
      .select({ result: runs.result })
      .from(runs)
      .where(owned)
      .for('update');
    if (current?.result.providerDispatches?.[stage] !== 1) return false;
    const { [stage]: _rejected, ...providerDispatches } = current.result.providerDispatches;
    await tx
      .update(runs)
      .set({
        result: {
          ...current.result,
          providerDispatches,
          dispatchedStages: current.result.dispatchedStages?.filter((entry) => entry !== stage),
          modelCalls: current.result.modelCalls?.filter((entry) => entry.stage !== stage),
        },
      })
      .where(owned);
    return true;
  });
}
