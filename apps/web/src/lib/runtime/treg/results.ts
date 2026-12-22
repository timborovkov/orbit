import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import { checkRequestBudgets } from '@/lib/budgets';
import { db, type Tx } from '@/lib/db';
import { loadPolicyContext, recordRequestUsage } from '@/lib/policy/gateway';
import { activeJobClaim, enqueueJob } from '@/lib/queue/jobs';
import type { JobRecord } from '@/lib/queue/types';
import { readTextBody } from '@/lib/runtime/read-text-body';
import { reportToSession } from '@/lib/runtime/sessions/store';
import { agentTregKey, hashContract, verifyContract } from '@/lib/runtime/treg/catalog';
import { settleTreg } from '@/lib/runtime/treg/usage';
import { actionIntents, agents, jobs, tregCatalog, tregUsage } from '@/lib/schema';
import { putObject } from '@/lib/storage/objects';

export const TREG_RESULT_JOB = 'treg.result';
/** What the database keeps of a result, and how much of it a session is shown when it arrives. */
const SAVED_CHARS = 2000;
const REPORTED_CHARS = 12_000;

/** Tell the session that asked for an operation how it ended. */
export async function reportTregResult(
  tx: Tx,
  intent: { id: string; sessionId: string | null; actionType: string },
  status: 'completed' | 'failed' | 'unconfirmed',
  text: string,
) {
  if (!intent.sessionId) return;
  await reportToSession(tx, intent.sessionId, {
    key: `${TREG_RESULT_JOB}:${intent.id}`,
    source: 'external',
    type: TREG_RESULT_JOB,
    body: `${intent.actionType}, action ${intent.id}: ${status}.\n${text.slice(0, REPORTED_CHARS)}`,
  });
}

export function atPath(value: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (current, segment) =>
        current && typeof current === 'object' && Object.hasOwn(current, segment)
          ? (current as Record<string, unknown>)[segment]
          : undefined,
      value,
    );
}
export async function storeTregMedia(response: Response, intentId: string) {
  const type = response.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream';
  const max = 32 * 1024 * 1024;
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing media.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > max) {
        await reader.cancel();
        throw new Error('Media exceeds the 32 MiB storage limit.');
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const key = 'treg-results/' + intentId;
  await putObject(key, Buffer.concat(chunks), type);
  return key;
}
export type TregOutput = {
  untrustedResult: string;
  callId: string | null;
  pending: boolean;
  reservedMicro?: number;
  truncated: boolean;
  mediaKey?: string;
  task?: string;
};
export async function saveTregResult(
  tx: Tx,
  agentId: string,
  intentId: string,
  key: string,
  output: TregOutput,
) {
  const canPoll = output.pending && output.task;
  await tx
    .update(tregUsage)
    .set({
      status: output.pending ? (canPoll ? 'pending' : 'unconfirmed') : 'completed',
      excerpt: output.untrustedResult.slice(0, SAVED_CHARS),
      mediaKey: output.mediaKey,
      pollTask: output.task,
      reservedMicro: output.reservedMicro,
      credentialBinding: hashContract(key),
    })
    .where(eq(tregUsage.intentId, intentId));
  if (canPoll)
    await enqueueJob(tx, {
      type: TREG_RESULT_JOB,
      payload: { agentId, intentId },
      idempotencyKey: TREG_RESULT_JOB + ':' + intentId,
      availableAt: new Date(Date.now() + 30_000),
    });
}
const ref = z.union([z.string().min(1).max(500), z.number().finite()]).transform(String);
async function continuationGet(
  endpoint: string,
  param: string,
  id: string,
  key: string,
  signal: AbortSignal,
) {
  const url = new URL('https://treg.to/call/' + endpoint);
  url.searchParams.set(param, id);
  const response = await fetch(url, {
    method: 'GET',
    headers: { 'X-Treg-Token': key, 'X-Treg-Route-Max-Cost': '0' },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Treg status request failed.');
  }
  return response;
}
export async function processTregResult(job: JobRecord, signal: AbortSignal) {
  const { intentId, agentId } = z
    .object({ intentId: z.uuid(), agentId: z.uuid() })
    .parse(job.payload);
  return db().transaction(async (tx) => {
    await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, agentId)).for('update');
    const [claim] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(activeJobClaim(job.id, job.claimedBy ?? '', job))
      .for('update');
    if (!claim) return;
    const [row] = await tx
      .select({ usage: tregUsage, intent: actionIntents, contract: tregCatalog.contract })
      .from(tregUsage)
      .innerJoin(actionIntents, eq(actionIntents.id, tregUsage.intentId))
      .innerJoin(tregCatalog, eq(tregCatalog.id, actionIntents.actionType))
      .where(
        and(
          eq(tregUsage.agentId, agentId),
          eq(tregUsage.intentId, intentId),
          inArray(tregUsage.status, ['pending', 'completed']),
        ),
      )
      .for('update', { of: tregUsage });
    if (!row) return;
    const { usage, intent, contract } = row;
    const [key, ctx] = await Promise.all([
      agentTregKey(tx, agentId),
      loadPolicyContext(agentId, 'system:treg-result', intent.runId, tx, {
        sessionId: intent.sessionId ?? undefined,
      }),
    ]);
    const retry = () => ({ deferUntil: new Date(Date.now() + 60_000) });
    const reconcileCharge = async () => {
      const id = usage.providerCallId;
      if (usage.chargedMicro !== null || !id || !/^[A-Za-z0-9_-]{1,180}$/.test(id)) return;
      if (!key || hashContract(key) !== usage.credentialBinding || !ctx) return;
      if (
        checkRequestBudgets(
          { budgets: ctx.budgets, activeRuns: 0, day: ctx.usage, month: ctx.usage.month },
          BigInt(0),
          1,
          { checkSpend: false },
        )
      )
        return retry();

      // The poll receipt belongs to a different call. Keep the hold until the original ledger confirms the charge.
      await recordRequestUsage(tx, agentId, new Date().toISOString().slice(0, 10), BigInt(0), 1);
      let cost: unknown;
      try {
        const receipt = await fetch('https://treg.to/calls/' + id, {
          headers: { 'X-Treg-Token': key },
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        });
        if (!receipt.ok && receipt.status !== 404) {
          await receipt.body?.cancel();
          return retry();
        }
        cost = atPath(
          JSON.parse(await readTextBody(receipt.body, 256_000, 'Treg ledger')),
          'ledger.charged_micro',
        );
      } catch {
        return retry();
      }
      if (
        !(typeof cost === 'number' || typeof cost === 'string') ||
        !/^\d+$/.test(String(cost)) ||
        !Number.isSafeInteger(Number(cost))
      )
        return retry();
      await settleTreg(intentId, String(cost), id, tx);
    };
    if (usage.status === 'completed') return reconcileCharge();
    const stop = async (reason: string) => {
      await tx
        .update(tregUsage)
        .set({ status: 'unconfirmed', excerpt: reason })
        .where(eq(tregUsage.intentId, intentId));
      await reportTregResult(tx, intent, 'unconfirmed', reason);
      return undefined;
    };
    if (
      !key ||
      !ctx ||
      !ctx.enabledTools.includes(intent.actionType) ||
      hashContract(key) !== usage.credentialBinding ||
      ['paused', 'stopped'].includes(ctx.lifecycle)
    )
      return stop('Polling stopped because access changed.');
    const descriptor = contract.continuation;
    if (
      !usage.pollTask ||
      !descriptor ||
      usage.pollCount >= 60 ||
      Date.now() - usage.createdAt.getTime() > 3_600_000
    )
      return stop('The provider result could not be confirmed within the polling window.');
    const quota = checkRequestBudgets(
      { budgets: ctx.budgets, activeRuns: 0, day: ctx.usage, month: ctx.usage.month },
      BigInt(0),
      1 + Number(Boolean(descriptor.result?.fetch)) + Number(Boolean(usage.providerCallId)),
      { checkSpend: false },
    );
    if (quota) return { deferUntil: new Date(Date.now() + 60_000) };
    await verifyContract(contract, key);
    await recordRequestUsage(tx, agentId, new Date().toISOString().slice(0, 10), BigInt(0), 1);
    const poll = await continuationGet(
      descriptor.poll.endpoint,
      descriptor.poll.param.name,
      usage.pollTask,
      key,
      signal,
    );
    const value: unknown = JSON.parse(await readTextBody(poll.body, 2_000_000, 'Treg status'));
    const statusBody =
      value &&
      typeof value === 'object' &&
      'output' in value &&
      !atPath(value, descriptor.status.path)
        ? value.output
        : value;
    const status = atPath(statusBody, descriptor.status.path);
    await tx
      .update(tregUsage)
      .set({ pollCount: usage.pollCount + 1 })
      .where(eq(tregUsage.intentId, intentId));
    if (typeof status === 'string' && descriptor.status.failure.includes(status)) {
      await settleTreg(intentId, '0', usage.providerCallId, tx);
      await tx
        .update(tregUsage)
        .set({ status: 'failed', excerpt: 'Provider reported ' + status })
        .where(eq(tregUsage.intentId, intentId));
      await reportTregResult(tx, intent, 'failed', 'Provider reported ' + status);
      return;
    }
    if (typeof status !== 'string' || !descriptor.status.success.includes(status))
      return {
        deferUntil: new Date(
          Date.now() + 1000 * Math.max(10, Math.min(60, descriptor.interval ?? 30)),
        ),
      };
    let text = JSON.stringify(
      descriptor.result?.path ? (atPath(statusBody, descriptor.result.path) ?? null) : statusBody,
    );
    let mediaKey: string | undefined;
    if (descriptor.result?.fetch && descriptor.result.fetch_param) {
      const param = descriptor.result.fetch_param;
      const target = ref.safeParse(
        param.value_from ? atPath(statusBody, param.value_from) : usage.pollTask,
      );
      if (!target.success) return stop('The completed task did not include a result reference.');
      await recordRequestUsage(tx, agentId, new Date().toISOString().slice(0, 10), BigInt(0), 1);
      const response = await continuationGet(
        descriptor.result.fetch,
        param.name,
        target.data,
        key,
        signal,
      );
      if (response.headers.get('content-type')?.includes('json'))
        text = await readTextBody(response.body, 2_000_000, 'Treg result');
      else mediaKey = await storeTregMedia(response, intentId);
    }
    // Before any cut, which could leave a part of the key behind.
    text = text.replaceAll(key, '[redacted]');
    await tx
      .update(tregUsage)
      .set({ status: 'completed', mediaKey, excerpt: text.slice(0, SAVED_CHARS) })
      .where(eq(tregUsage.intentId, intentId));
    await reportTregResult(
      tx,
      intent,
      'completed',
      mediaKey ? 'Media saved in Treg activity.' : text,
    );
    return reconcileCharge();
  });
}

/** Give up on results nobody polls for any more. The caller holds the agent lock. */
export async function abandonTregResults(tx: Tx, agentId: string, intentIds?: string[]) {
  const reason = 'Orbit stopped waiting for the provider. The outcome is unknown.';
  const abandoned = await tx
    .update(tregUsage)
    .set({ status: 'unconfirmed' })
    .where(
      and(
        eq(tregUsage.agentId, agentId),
        eq(tregUsage.status, 'pending'),
        intentIds && inArray(tregUsage.intentId, intentIds),
      ),
    )
    .returning({ intentId: tregUsage.intentId });
  if (!abandoned.length) return;
  const intents = await tx
    .select()
    .from(actionIntents)
    .where(
      inArray(
        actionIntents.id,
        abandoned.map(({ intentId }) => intentId),
      ),
    );
  for (const intent of intents) await reportTregResult(tx, intent, 'unconfirmed', reason);
}

/** Results whose polling job died or was cancelled, for one agent or for all. */
export async function reconcileTregResults(agentId?: string) {
  const orphaned = await db()
    .select({ agentId: tregUsage.agentId, intentId: tregUsage.intentId })
    .from(tregUsage)
    .innerJoin(
      jobs,
      and(
        eq(jobs.type, TREG_RESULT_JOB),
        eq(sql`${jobs.payload}->>'intentId'`, sql`${tregUsage.intentId}::text`),
        inArray(jobs.status, ['dead', 'cancelled']),
      ),
    )
    .where(
      and(eq(tregUsage.status, 'pending'), agentId ? eq(tregUsage.agentId, agentId) : undefined),
    );
  for (const [owner, rows] of Map.groupBy(orphaned, (row) => row.agentId))
    await db().transaction(async (tx) => {
      await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, owner)).for('update');
      await abandonTregResults(
        tx,
        owner,
        rows.map(({ intentId }) => intentId),
      );
    });
}
