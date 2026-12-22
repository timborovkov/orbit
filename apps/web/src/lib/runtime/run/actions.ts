import { and, eq, sql } from 'drizzle-orm';

import { budgetViolationMessage, checkToolStepLimit } from '@/lib/budgets';
import { db } from '@/lib/db';
import { authorizeAction, loadPolicyContext } from '@/lib/policy/gateway';
import { actionIdempotencyKey } from '@/lib/runtime/action-idempotency';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { channelAction } from '@/lib/runtime/channels/registry';
import { retryableStore } from '@/lib/runtime/errors';
import { enqueueOutbound } from '@/lib/runtime/outbound/dispatch';
import { assertOwned } from '@/lib/runtime/run/ownership';
import type { PreparedRun } from '@/lib/runtime/run/scope';
import type { SimulateOptions } from '@/lib/runtime/simulation';
import { manualXReplyMessage } from '@/lib/runtime/x/manual-reply-input';
import { routeManualXReply } from '@/lib/runtime/x/manual-reply-review';
import { loadXReplyTarget, resolveXReplyKey } from '@/lib/runtime/x/reply';
import { X_REPLY_ACTION, xReplyDraft } from '@/lib/runtime/x/reply-input';
import { actionIntents, runs } from '@/lib/schema';

/** Apply channel rules and policy to each proposed action, then queue allowed delivery. */
export function createActionHandler(state: PreparedRun): NonNullable<SimulateOptions['onActions']> {
  const {
    run,
    agent,
    budgets,
    executionToken,
    claim,
    channelMode,
    telemetry,
    sourceEvent,
    publication,
    shadowFeedDraft,
    xReplyEnabled,
    xDiscovery,
    xReplyLive,
    editorial,
  } = state;
  return async (actions, partial, stage) => {
    if (channelMode === 'draft') return [];
    await assertOwned(run.id, executionToken);
    // Tool invocations are gated separately from paid inference stages
    // (evaluator/main). Do not add steps.length — that double-counts.
    const stepLimit = checkToolStepLimit(partial.toolCalls?.length ?? 0, budgets);
    if (stepLimit) {
      await telemetry.withSpan(
        'orbit.budget',
        {
          stage,
          budget_violation: stepLimit,
          agent_id: run.agentId,
          run_id: run.id,
        },
        () => undefined,
      );
      return actions.map((action) => ({
        ...action,
        policy: 'denied' as const,
        effect: budgetViolationMessage(stepLimit),
      }));
    }
    const ctx = await retryableStore(() => loadPolicyContext(run.agentId, run.actor, run.id));
    if (!ctx) {
      return actions.map((action) => ({
        ...action,
        policy: 'denied' as const,
        effect: 'Agent unavailable for policy checks.',
      }));
    }
    const target =
      xReplyLive && stage === 'main' && actions.length
        ? await retryableStore(() => loadXReplyTarget(db(), run.agentId, { runId: run.id }))
        : null;
    return await Promise.all(
      actions.map(async (action, index) => {
        const xReply = xReplyEnabled && (action.type === X_REPLY_ACTION || action.type === 'reply');
        const actionType = xReply ? X_REPLY_ACTION : action.type;
        const xDraft = xReply ? xReplyDraft.safeParse(action.draft) : null;
        const manualInput = {
          agentId: run.agentId,
          runId: run.id,
          targetRunId: run.id,
          executionToken,
          originKey: 'run:' + run.id + ':' + index,
          draft: xReplyDraft.safeParse(action.draft).data ?? null,
          rationale: action.reason,
          manualAtStart: agent.manualXReplyReview,
        };
        const manualResult = (
          review: NonNullable<Awaited<ReturnType<typeof routeManualXReply>>>,
        ) => ({
          ...action,
          type: X_REPLY_ACTION,
          replyReviewId: 'id' in review ? review.id : undefined,
          policy: 'id' in review ? ('suppressed' as const) : ('deny' as const),
          effect: 'id' in review ? manualXReplyMessage : review.error,
        });
        if (
          xDiscovery &&
          !publication &&
          stage === 'main' &&
          (action.type === X_REPLY_ACTION || action.type === 'reply') &&
          (!target || target.restriction || shadowFeedDraft || !xDraft?.success)
        ) {
          const manual = await retryableStore(() =>
            db().transaction((tx) => routeManualXReply(tx, manualInput)),
          );
          if (manual) return manualResult(manual);
        }
        if ((xReplyEnabled && (!xReply || stage !== 'main')) || (publication && stage !== 'main')) {
          return {
            ...action,
            policy: 'suppressed' as const,
            effect: 'Channel queues only final drafts.',
          };
        }
        if (
          publication &&
          (actionType !== publication.actionType || !publication.validateDraft(action.draft))
        ) {
          return {
            ...action,
            policy: 'deny' as const,
            effect: 'The publication draft is invalid.',
          };
        }
        if (target?.restriction && xReply)
          return {
            ...action,
            type: actionType,
            policy: 'deny' as const,
            effect: target.restriction,
          };
        if (xReplyLive && (!target || !xDraft?.success)) {
          return {
            ...action,
            type: actionType,
            policy: 'deny' as const,
            effect:
              'An X reply needs a matching post, author and draft of up to 280 characters without additional mentions.',
          };
        }
        if (xReply && !xReplyLive && xDraft && !xDraft.success) {
          return {
            ...action,
            type: actionType,
            policy: 'deny' as const,
            effect: 'An X reply needs a draft of up to 280 characters without additional mentions.',
          };
        }
        if (shadowFeedDraft)
          return {
            ...action,
            type: actionType,
            policy: 'suppressed' as const,
            effect: 'Practice draft only. Nothing was queued for delivery.',
          };
        const decision = await telemetry.withSpan(
          'orbit.policy',
          {
            tool: actionType,
            stage,
            agent_id: run.agentId,
            run_id: run.id,
            job_id: claim?.jobId,
            lifecycle: agent.lifecycle,
          },
          async () =>
            retryableStore(() => {
              const candidate = {
                type: actionType,
                recipients: publication
                  ? []
                  : xReplyLive && target
                    ? [target.recipient]
                    : run.recipients,
                requiresReview: Boolean(publication && sourceEvent?.payload.requiresReview),
                preliminary: stage === 'evaluator',
                executionToken,
                payload: {
                  draft: xDraft?.data ?? action.draft,
                  reason: action.reason,
                  ...(xReplyLive && target
                    ? { xUserId: target.userId, connectionId: target.connectionId }
                    : {}),
                  ...(publication
                    ? {
                        richDraft: Boolean(editorial?.formats?.length),
                        accountId: sourceEvent?.accountId,
                        connectionId: sourceEvent?.payload.connectionId,
                      }
                    : {}),
                },
              };
              if (xReplyLive && target) {
                return db().transaction(async (tx) => {
                  const manual = await routeManualXReply(tx, manualInput);
                  if (manual) return { manual };
                  const idempotencyKey = await resolveXReplyKey(
                    tx,
                    run.agentId,
                    target.userId,
                    target.postId,
                  );
                  return authorizeAction(ctx, { ...candidate, idempotencyKey }, tx);
                });
              }
              const idempotencyKey = publication
                ? `${publication.actionType}:${run.agentId}:${run.id}`
                : actionIdempotencyKey({
                    runId: run.id,
                    stage,
                    actionType: action.type,
                    index,
                    reason: action.reason,
                  });
              return authorizeAction(ctx, { ...candidate, idempotencyKey });
            }),
        );
        if ('manual' in decision) return manualResult(decision.manual);
        await telemetry.withSpan(
          'orbit.tool',
          {
            tool: actionType,
            stage,
            policy_decision: decision.decision,
            agent_id: run.agentId,
            run_id: run.id,
          },
          () => undefined,
        );
        // Preserve edited drafts from approval review payloads when present.
        const draft =
          decision.payload && 'draft' in decision.payload
            ? typeof decision.payload.draft === 'string' || decision.payload.draft === null
              ? decision.payload.draft
              : action.draft
            : action.draft;
        if (stage === 'main' && decision.decision === 'allow' && channelAction(actionType)) {
          await retryableStore(() =>
            db().transaction(async (tx) => {
              if (!(await lockApprovalAgent(tx, run.agentId))) return;
              const [owned] = await tx
                .select({ id: runs.id })
                .from(runs)
                .where(
                  and(
                    eq(runs.id, run.id),
                    eq(runs.executionToken, executionToken),
                    eq(runs.status, 'running'),
                    sql`${runs.expiresAt} > now()`,
                  ),
                )
                .for('update');
              if (!owned) return;
              const [intent] = await tx
                .select()
                .from(actionIntents)
                .where(
                  and(
                    eq(actionIntents.id, decision.intentId),
                    eq(actionIntents.agentId, run.agentId),
                  ),
                );
              if (intent) await enqueueOutbound(tx, intent, run.actor);
            }),
          );
        }
        return {
          ...action,
          type: actionType,
          draft,
          intentId: decision.intentId,
          policy: decision.decision,
          effect: decision.reasons.join(' '),
        };
      }),
    );
  };
}
