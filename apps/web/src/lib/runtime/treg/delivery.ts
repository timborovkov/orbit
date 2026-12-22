import { eq } from 'drizzle-orm';

import { budgetViolationMessage, checkRequestBudgets } from '@/lib/budgets';
import { loadPolicyContext, recordRequestUsage } from '@/lib/policy/gateway';
import type { ChannelAction } from '@/lib/runtime/channels/types';
import { agentTregKey, capabilityFor } from '@/lib/runtime/treg/catalog';
import { callOperation, operationInput } from '@/lib/runtime/treg/operation-call';
import { reportTregResult, saveTregResult } from '@/lib/runtime/treg/results';
import { settleTreg, tregAllowance } from '@/lib/runtime/treg/usage';
import { tregCatalog, tregUsage } from '@/lib/schema';

export const reserveTregWrite: NonNullable<ChannelAction['reserveDispatch']> = async (tx, row) => {
  const available = await tregAllowance(tx, row.agentId);
  if (available === 0) return 'Treg spending limit reached.';
  await tx.insert(tregUsage).values({
    intentId: row.intentId,
    agentId: row.agentId,
    reservedMicro: available ?? 1_000_000,
    status: 'unconfirmed',
  });
};
export const releaseTregWrite: NonNullable<ChannelAction['releaseBeforeSend']> = async (
  tx,
  row,
) => {
  await tx.delete(tregUsage).where(eq(tregUsage.intentId, row.intentId));
};

export const prepareTregDelivery: ChannelAction['prepareDelivery'] = async (
  tx,
  outbound,
  intent,
) => {
  const [entry] = await tx.select().from(tregCatalog).where(eq(tregCatalog.id, intent.actionType));
  const input = operationInput.safeParse(intent.payload.input);
  if (
    !entry ||
    entry.contract.effect !== 'write' ||
    capabilityFor(entry.contract) !== intent.actionType ||
    !input.success
  )
    return { error: 'Treg operation or input changed.' };
  const key = await agentTregKey(tx, intent.agentId);
  if (!key) return { error: 'The Treg credential is missing.' };
  const [reservation] = await tx
    .select({ held: tregUsage.reservedMicro })
    .from(tregUsage)
    .where(eq(tregUsage.intentId, intent.id));
  if (!reservation) return { error: 'The Treg spending reservation is missing.' };
  const available = await tregAllowance(tx, intent.agentId, intent.id);
  if (available === 0) return { error: 'Treg spending limit reached.' };
  const ceiling = available === null ? null : Math.min(reservation.held, available);
  const ctx = await loadPolicyContext(intent.agentId, 'system:outbound', intent.runId, tx, {
    sessionId: intent.sessionId ?? undefined,
  });
  if (!ctx) return { error: 'Agent unavailable.' };
  const violation = checkRequestBudgets(
    { budgets: ctx.budgets, activeRuns: 0, day: ctx.usage, month: ctx.usage.month },
    BigInt(0),
    1,
    { checkSpend: false },
  );
  if (violation) return { error: budgetViolationMessage(violation) };
  return {
    recipients: intent.recipients,
    send: async (signal) => {
      await recordRequestUsage(
        tx,
        intent.agentId,
        new Date().toISOString().slice(0, 10),
        BigInt(0),
        1,
      );
      try {
        const output = await callOperation(
          entry.contract,
          input.data,
          key,
          outbound.intentId,
          signal,
          ceiling,
          (charge, ref) => settleTreg(intent.id, charge, ref, tx),
        );
        await saveTregResult(tx, intent.agentId, intent.id, key, output);
        // One that is still running is reported when polling ends.
        if (!output.pending || !output.task)
          await reportTregResult(
            tx,
            intent,
            output.pending ? 'unconfirmed' : 'completed',
            output.untrustedResult,
          );
        return {
          ok: true,
          id: output.callId ?? intent.id,
          raw: {
            callId: output.callId,
            pending: output.pending,
            excerpt: output.untrustedResult.slice(0, 1200),
          },
        };
      } catch {
        await tx
          .update(tregUsage)
          .set({ status: 'unconfirmed' })
          .where(eq(tregUsage.intentId, intent.id));
        return { ok: false, retryable: false, error: 'The Treg operation could not be confirmed.' };
      }
    },
  };
};
