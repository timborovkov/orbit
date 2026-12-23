import { and, eq, inArray, sql } from 'drizzle-orm';

import { type Db, db, type Tx } from '@/lib/db';
import { recipientConsentFailure } from '@/lib/policy/consent';
import { evaluateCandidate, loadPolicyContext } from '@/lib/policy/gateway';
import type { JobRecord } from '@/lib/queue/types';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { channelAction, channelOutboundJobTypes } from '@/lib/runtime/channels/registry';
import type { ChannelAction } from '@/lib/runtime/channels/types';
import { RetryableInfrastructureError } from '@/lib/runtime/errors';
import { INTRODUCTION_REVIEW } from '@/lib/runtime/introductions/types';
import {
  claimOutboundForSending,
  deliveryTiming,
  loadOutboundForDispatch,
  markOutboundStatus,
  reportOutcomes,
} from '@/lib/runtime/outbound/dispatch';
import { CHANNEL_OUTBOUND_JOB, OUTBOUND_PAUSE_LOCK } from '@/lib/runtime/outbound/types';
import { recordOutboundUsage } from '@/lib/runtime/outbound/usage';
import { schedulePublicationMetrics } from '@/lib/runtime/routines/metrics';
import { unconfirmedDmHoldsBudget } from '@/lib/runtime/x/dm/reconcile';
import { xActionGrant } from '@/lib/runtime/x/grants';
import {
  manualXReplyActive,
  manualXReplyBlocksDelivery,
} from '@/lib/runtime/x/manual-reply-review';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { reconcileThreadSegment } from '@/lib/runtime/x/thread-recovery';
import {
  actionIntents,
  agents,
  controls,
  jobs,
  outboundActions,
  policyDecisions,
} from '@/lib/schema';

const uncertainDelivery =
  'Delivery could not be confirmed. Check the provider account before taking further action.';

const PAUSE_CHECK_MS = 60_000;

/** Why a delivery waits for an administrator, who paused the agent or everything. */
async function pauseReason(store: Db | Tx, agentId: string) {
  const [agent] = await store
    .select({ lifecycle: agents.lifecycle })
    .from(agents)
    .where(eq(agents.id, agentId));
  if (agent?.lifecycle === 'paused') return 'Waiting for the agent to be resumed.';
  const [global] = await store
    .select({ paused: controls.paused })
    .from(controls)
    .where(eq(controls.id, 1));
  if (agent?.lifecycle !== 'stopped' && (global?.paused ?? true))
    return 'Waiting for the global outbound pause to end.';
}

async function lockOwnedJob(tx: Tx, job: JobRecord, outboundId: string) {
  const [row] = await tx.select().from(jobs).where(eq(jobs.id, job.id)).for('update');
  if (!row || row.type !== job.type || row.payload.outboundId !== outboundId) return null;
  if (row.status === 'cancelled') return row;
  return row.status === 'claimed' &&
    job.claimedBy &&
    row.claimedBy === job.claimedBy &&
    row.attempts === job.attempts &&
    row.claimExpiresAt &&
    row.claimExpiresAt > new Date()
    ? row
    : null;
}

async function reserveNonIdempotentDelivery(
  job: JobRecord,
  outbound: typeof outboundActions.$inferSelect,
  signal: AbortSignal,
  handler?: ChannelAction,
) {
  return db().transaction(async (tx) => {
    await lockApprovalAgent(tx, outbound.agentId);
    const jobRow = await lockOwnedJob(tx, job, outbound.id);
    if (jobRow?.status !== 'claimed') return false;
    const [row] = await tx
      .select()
      .from(outboundActions)
      .where(eq(outboundActions.id, outbound.id))
      .for('update');
    if (!row || row.jobId !== job.id) return false;
    if (row.status === 'sending' && !row.providerMessageId) {
      if (
        row.dispatchAttempt !== job.attempts ||
        row.providerResult?.outcome === 'uncertain-thread'
      ) {
        if (row.actionType === 'x.post') {
          const reconciled = await reconcileThreadSegment(tx, row, signal);
          if (reconciled) return 'deferUntil' in reconciled ? reconciled : false;
        }
        await markOutboundStatus(tx, row.id, {
          status: 'failed',
          reason: uncertainDelivery,
          completedAt: new Date(),
        });
      }
      return false;
    }
    if (row.status !== 'queued') return false;
    if (row.actionType === X_REPLY_ACTION && (await manualXReplyActive(tx, row.agentId))) {
      await markOutboundStatus(tx, row.id, {
        status: 'blocked',
        reason: 'This agent uses manual X reply review.',
        completedAt: new Date(),
      });
      return false;
    }
    await handler?.refreshCredentials?.(tx, row);
    const blocked = await handler?.reserveDispatch?.(tx, row);
    if (blocked) {
      await markOutboundStatus(tx, row.id, {
        status: 'blocked',
        reason: blocked,
        completedAt: new Date(),
      });
      return false;
    }
    await markOutboundStatus(tx, row.id, {
      status: 'sending',
      dispatchAttempt: job.attempts,
      dispatchedAt: new Date(),
      // Any recorded rejection belonged to a preceding attempt.
      providerResult: null,
    });
    return true;
  });
}

export async function processOutboundJob(
  job: JobRecord,
  signal: AbortSignal,
  override?: { actionType: string; prepareDelivery: ChannelAction['prepareDelivery'] },
) {
  const { outboundId } = job.payload;
  const actor = typeof job.payload.actor === 'string' ? job.payload.actor : 'system:outbound';
  if (typeof outboundId !== 'string') throw new Error('Outbound job missing outboundId');
  const loaded = await loadOutboundForDispatch(outboundId);
  if (!loaded) return;
  const { outbound } = loaded;
  const handler = channelAction(outbound.actionType)?.action;
  if (override && override.actionType !== outbound.actionType) return;
  if (handler && job.type !== (handler.jobType ?? CHANNEL_OUTBOUND_JOB)) return;
  // Before anything is prepared, spent or marked. The dispatch transaction checks it again.
  const paused = outbound.status === 'queued' && (await pauseReason(db(), outbound.agentId));
  if (paused) {
    await db()
      .update(outboundActions)
      .set({ reason: paused, updatedAt: new Date() })
      .where(and(eq(outboundActions.id, outbound.id), eq(outboundActions.status, 'queued')));
    return { deferUntil: new Date(Date.now() + PAUSE_CHECK_MS) };
  }
  if (handler?.dispatch && !override) return handler.dispatch(job, signal);
  const prepare = override?.prepareDelivery ?? handler?.prepareDelivery;
  const nonIdempotent = handler?.requiresDispatchMarker;
  // Commit before attempting a provider call whose outcome can be ambiguous.
  if (nonIdempotent) {
    const reserved = await reserveNonIdempotentDelivery(
      job,
      outbound,
      signal,
      override ? undefined : handler,
    );
    if (!reserved) return;
    if (typeof reserved === 'object' && reserved.deferUntil)
      return { deferUntil: reserved.deferUntil };
  }

  // Agent and controls locks serialize the final policy check with pause/stop. The controls lock
  // is shared: a pause still waits for sends in flight, but agents do not wait for each other.
  const dispatch = await db().transaction(async (tx) => {
    await lockApprovalAgent(tx, outbound.agentId);
    // Taken in order, so a waiting pause goes before sends that arrive after it.
    await tx.execute(sql`select pg_advisory_xact_lock_shared(${OUTBOUND_PAUSE_LOCK})`);
    await tx.select().from(controls).where(eq(controls.id, 1)).for('share');
    const jobRow = await lockOwnedJob(tx, job, outbound.id);
    if (!jobRow || (outbound.jobId !== null && outbound.jobId !== job.id)) return null;
    const claimed = await claimOutboundForSending(tx, outbound.id);
    if (!claimed) return null;
    const { row } = claimed;
    if (row.jobId !== null && row.jobId !== job.id) return null;
    if (claimed.alreadySent) {
      if (claimed.reconciled && row.providerMessageId) {
        await markOutboundStatus(tx, row.id, {
          status: 'sent',
          provider: row.provider ?? handler?.provider ?? null,
          providerMessageId: row.providerMessageId,
          providerResult: row.providerResult ?? { reconciled: true },
          completedAt: new Date(),
        });
      }
      return null;
    }
    if ('terminal' in claimed && claimed.terminal) return null;
    if (nonIdempotent && row.dispatchAttempt !== job.attempts) return null;
    const block = async (reason: string) => {
      await handler?.releaseBeforeSend?.(tx, row);
      await markOutboundStatus(tx, row.id, {
        status: 'blocked',
        reason:
          handler?.idempotencyWindowMs && job.attempts > 1
            ? `${reason} An earlier attempt may have reached the provider. Check the provider outcome.`
            : reason,
        completedAt: new Date(),
      });
    };
    if (jobRow.status === 'cancelled') {
      await block('Outbound send cancelled before dispatch.');
      return null;
    }
    const [intent] = await tx
      .select()
      .from(actionIntents)
      .where(and(eq(actionIntents.id, row.intentId), eq(actionIntents.agentId, row.agentId)));
    if (
      !intent ||
      intent.actionType !== row.actionType ||
      intent.actionType === INTRODUCTION_REVIEW ||
      (intent.reviewStatus !== null && intent.reviewStatus !== 'approved') ||
      intent.decision !== 'allow'
    ) {
      await block('Proposal was not authorized for dispatch.');
      return null;
    }
    if (await manualXReplyBlocksDelivery(tx, intent)) {
      await block('This reply is assigned to manual X reply review.');
      return null;
    }
    if (!handler || !prepare) {
      await block('No outbound adapter is available for this action.');
      return null;
    }
    const deferBeforeSend = async (reason: string, deferUntil: Date) => {
      await handler?.releaseBeforeSend?.(tx, row);
      await markOutboundStatus(tx, row.id, {
        status: 'queued',
        reason,
        dispatchAttempt: nonIdempotent ? null : row.dispatchAttempt,
        dispatchedAt: nonIdempotent ? null : row.dispatchedAt,
      });
      return { deferUntil };
    };
    const held = await pauseReason(tx, row.agentId);
    if (held) return deferBeforeSend(held, new Date(Date.now() + PAUSE_CHECK_MS));
    const timing = await deliveryTiming(tx, intent, row);
    if (timing.eligibleAt && timing.eligibleAt.getTime() > Date.now())
      return deferBeforeSend(
        timing.waitingFor ?? 'Waiting for the response delay.',
        timing.eligibleAt,
      );
    const delivery = await prepare(tx, row, intent);
    if ('error' in delivery) {
      if (delivery.deferUntil) return deferBeforeSend(delivery.error, delivery.deferUntil);
      // Preserve terminal provider diagnostics, such as a disconnected account.
      await tx.insert(policyDecisions).values({
        agentId: row.agentId,
        actionType: row.actionType,
        intentId: intent.id,
        actor,
        decision: 'deny',
        reasons: [delivery.error],
      });
      await block(delivery.error);
      return null;
    }
    const ctx = await loadPolicyContext(row.agentId, actor, {
      sessionId: intent.sessionId,
      store: tx,
    });
    if (!ctx) {
      await block('Agent unavailable for dispatch policy checks.');
      return null;
    }
    const consent = await recipientConsentFailure(
      tx,
      row.agentId,
      row.actionType,
      delivery.recipients,
      ctx.consentRequiredTools,
      intent.payload,
    );
    const policy = evaluateCandidate(
      ctx,
      {
        type: row.actionType,
        grant: await xActionGrant(tx, row.agentId, { ...intent, type: row.actionType }),
        idempotencyKey: row.idempotencyKey,
        payload: intent.payload,
        recipients: delivery.recipients,
      },
      consent,
      false,
      { skipApproval: intent.reviewStatus === 'approved' },
    );
    const audit = {
      agentId: row.agentId,
      runId: intent.runId,
      sessionId: intent.sessionId,
      actionType: row.actionType,
      intentId: intent.id,
      actor,
    };
    if (policy.decision !== 'allow') {
      await tx
        .insert(policyDecisions)
        .values({ ...audit, decision: policy.decision, reasons: policy.reasons });
      await block(policy.reasons.join(' ') || 'Dispatch blocked by policy.');
      return null;
    }

    if (await unconfirmedDmHoldsBudget(tx, ctx, row.id))
      return deferBeforeSend(
        'An unconfirmed X DM is holding an outbound budget slot.',
        new Date(Date.now() + 60_000),
      );

    if (signal.aborted && nonIdempotent) {
      await handler?.releaseBeforeSend?.(tx, row);
      await markOutboundStatus(tx, row.id, {
        status: 'queued',
        dispatchedAt: null,
        dispatchAttempt: null,
      });
      return { retryable: 'Worker stopped before delivery.' };
    }
    if (
      handler.idempotencyWindowMs &&
      job.attempts > 1 &&
      Date.now() - (row.dispatchedAt ?? row.createdAt).getTime() >= handler.idempotencyWindowMs
    ) {
      await markOutboundStatus(tx, row.id, {
        status: 'failed',
        reason:
          'The provider retry window expired. Check the provider outcome before sending again.',
        completedAt: new Date(),
      });
      return null;
    }
    signal.throwIfAborted();
    const provider = delivery.provider ?? handler.provider;
    const outcome = await delivery.send(signal).catch(async (error: unknown) => {
      if (!nonIdempotent) throw error;
      if (
        row.actionType === 'x.post' &&
        intent.payload.richDraft === true &&
        row.body.startsWith('Thread:\n')
      ) {
        await markOutboundStatus(tx, row.id, {
          status: 'sending',
          provider,
          reason: 'Checking X for the last thread segment.',
          providerResult: { outcome: 'uncertain-thread' },
        });
        return { reconcile: true } as const;
      }
      await markOutboundStatus(tx, row.id, {
        status: 'failed',
        reason: uncertainDelivery,
        provider,
        providerResult: { outcome: 'uncertain' },
        completedAt: new Date(),
      });
      return null;
    });
    if (!outcome) return null;
    if ('reconcile' in outcome) return { deferUntil: new Date(Date.now() + 30000) };
    if (outcome.ok) {
      const sentAt = new Date();
      const segments = outcome.threadSegment ? [...row.threadPostIds, outcome.id] : [];
      if (segments.length) {
        await tx
          .update(outboundActions)
          .set({ threadPostIds: segments, threadStartedAt: row.threadStartedAt ?? sentAt })
          .where(eq(outboundActions.id, row.id));
        if (!outcome.threadSegment?.last) {
          await recordOutboundUsage(tx, row.agentId);
          await markOutboundStatus(tx, row.id, {
            status: 'queued',
            dispatchAttempt: null,
            dispatchedAt: null,
            provider,
            reason: 'Thread in progress.',
          });
          return { deferUntil: sentAt };
        }
      }
      await schedulePublicationMetrics(tx, row, intent, sentAt);
      await markOutboundStatus(tx, row.id, {
        status: 'sent',
        reason: null,
        provider,
        providerMessageId: segments[0] ?? outcome.id,
        providerResult: segments.length
          ? {
              ...outcome.raw,
              url: 'https://x.com/i/web/status/' + segments[0],
              threadPostIds: segments,
            }
          : outcome.raw,
        completedAt: new Date(),
      });
      await recordOutboundUsage(
        tx,
        row.agentId,
        1,
        row.actionType === 'x_dm.reply' ? row.dispatchedAt?.toISOString().slice(0, 10) : undefined,
      );
      await tx
        .insert(policyDecisions)
        .values({ ...audit, decision: 'allow', reasons: ['Outbound action sent.'] });
      return null;
    }
    if (outcome.retryable && (!nonIdempotent || job.attempts < job.maxAttempts)) {
      if (nonIdempotent) {
        await markOutboundStatus(tx, row.id, {
          status: 'queued',
          provider,
          reason: outcome.error,
          providerResult: outcome.raw ?? null,
          dispatchAttempt: null,
          dispatchedAt: null,
        });
      }
      return { retryable: outcome.error, retryAt: outcome.retryAt };
    }
    await markOutboundStatus(tx, row.id, {
      status: 'failed',
      reason: outcome.error,
      provider,
      providerResult: outcome.raw ?? null,
      completedAt: new Date(),
    });
    return null;
  });
  if (!dispatch) return;
  if ('deferUntil' in dispatch) return dispatch;
  throw new RetryableInfrastructureError(dispatch.retryable, dispatch.retryAt);
}

function exhaustedOutboundMessage(reason: string) {
  const detail = reason.trim().slice(0, 200);
  return detail
    ? `Outbound send retries exhausted (${detail}).`
    : 'Outbound send retries exhausted after repeated provider failures.';
}

/**
 * When the queue dead-letters an outbound job, mark non-terminal outbound
 * rows failed (or reconcile as sent when a provider id was already recorded).
 */
export async function finalizeExhaustedOutboundJob(
  payload: Record<string, unknown>,
  reason: string,
) {
  const outboundId = typeof payload.outboundId === 'string' ? payload.outboundId : null;
  if (!outboundId) return;
  const inspectable = exhaustedOutboundMessage(reason);
  await db().transaction(async (tx) => {
    const [owner] = await tx
      .select({ agentId: outboundActions.agentId })
      .from(outboundActions)
      .where(eq(outboundActions.id, outboundId));
    if (!owner) return;
    await lockApprovalAgent(tx, owner.agentId);
    const row = (
      await tx
        .select()
        .from(outboundActions)
        .where(eq(outboundActions.id, outboundId))
        .for('update')
    ).at(0);
    if (!row) return;
    if (row.status === 'sent' || row.status === 'blocked' || row.status === 'failed') return;
    if (row.providerMessageId) {
      await markOutboundStatus(tx, outboundId, {
        status: 'sent',
        provider: row.provider ?? channelAction(row.actionType)?.action.provider ?? null,
        providerMessageId: row.providerMessageId,
        providerResult: row.providerResult ?? { reconciled: true },
        completedAt: new Date(),
      });
      return;
    }
    await markOutboundStatus(tx, outboundId, {
      status: 'failed',
      reason:
        row.status === 'sending' && row.dispatchAttempt !== null ? uncertainDelivery : inspectable,
      completedAt: new Date(),
    });
  });
}

/**
 * Close deliveries whose job reached this end without them, and tell the agent. Safe to repeat:
 * it only touches rows that are still open.
 */
async function closeOrphanedDeliveries(jobStatus: 'dead' | 'cancelled', message: string) {
  const orphaned = sql`o.status IN ('queued', 'sending')
    AND EXISTS (
      SELECT 1 FROM jobs AS j
      WHERE j.status = ${jobStatus}
        AND j.type IN (${sql.join(
          channelOutboundJobTypes().map((type) => sql`${type}`),
          sql`, `,
        )})
        AND (j.id = o.job_id OR j.payload->>'outboundId' = o.id::text)
    )`;
  const owners = await db().execute<{ agent_id: string }>(
    sql`SELECT DISTINCT o.agent_id FROM outbound_actions AS o WHERE ${orphaned}`,
  );
  for (const { agent_id: agentId } of owners)
    await db().transaction(async (tx) => {
      await lockApprovalAgent(tx, agentId);
      const closed = await tx.execute<{ id: string }>(sql`
      UPDATE outbound_actions AS o
      SET
        status = CASE
          WHEN o.provider_message_id IS NOT NULL THEN 'sent'
          WHEN ${jobStatus} = 'dead' OR (o.status = 'sending' AND o.dispatch_attempt IS NOT NULL) THEN 'failed'
          ELSE 'blocked'
        END,
        reason = CASE
          WHEN o.provider_message_id IS NOT NULL THEN NULL
          WHEN o.status = 'sending' AND o.dispatch_attempt IS NOT NULL THEN ${uncertainDelivery}
          ELSE ${message}
        END,
        provider_result = CASE
          WHEN o.provider_message_id IS NOT NULL THEN coalesce(o.provider_result, '{"reconciled":true}'::jsonb)
          ELSE o.provider_result
        END,
        completed_at = coalesce(o.completed_at, now()),
        updated_at = now()
      WHERE o.agent_id = ${agentId} AND ${orphaned}
      RETURNING o.id
    `);
      await reportOutcomes(
        tx,
        closed.map(({ id }) => id),
      );
    });
}

/** Deliveries whose job died before its dead-letter callback finished, or was cancelled. */
export async function reconcileOutboundJobs() {
  await closeOrphanedDeliveries(
    'dead',
    exhaustedOutboundMessage('reconciled after dead-letter callback failure'),
  );
  await closeOrphanedDeliveries('cancelled', 'Outbound send cancelled before dispatch.');
}

/** A stop cancelled these jobs: close their deliveries so nothing stays queued. */
export async function finalizeOutboundForCancelledJobs(
  store: Tx,
  cancelledJobIds: string[],
  reason: string,
) {
  if (!cancelledJobIds.length) return;
  const now = new Date();
  const closed = await store
    .update(outboundActions)
    .set({
      status: sql`CASE WHEN ${outboundActions.status} = 'sending' AND ${outboundActions.dispatchAttempt} IS NOT NULL THEN 'failed' ELSE 'blocked' END`,
      reason: sql`CASE WHEN ${outboundActions.status} = 'sending' AND ${outboundActions.dispatchAttempt} IS NOT NULL THEN ${uncertainDelivery} ELSE ${reason} END`,
      completedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        inArray(outboundActions.jobId, cancelledJobIds),
        inArray(outboundActions.status, ['queued', 'sending']),
      ),
    )
    .returning({ id: outboundActions.id });
  await reportOutcomes(
    store,
    closed.map(({ id }) => id),
  );
}
