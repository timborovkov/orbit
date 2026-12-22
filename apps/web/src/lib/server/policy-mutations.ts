import 'server-only';

import { and, eq, sql } from 'drizzle-orm';

import { approvalReviewLimit } from '@/lib/approvals/rules';
import { db, type Tx } from '@/lib/db';
import { recipientConsentFailure } from '@/lib/policy/consent';
import { evaluateCandidate, loadPolicyContext } from '@/lib/policy/gateway';
import type { ConsentScope } from '@/lib/policy/scopes';
import { requirePrincipalScope } from '@/lib/principal';
import {
  expireApproval,
  lockApprovalAgent,
  recordApprovalReviews,
  settleApprovalRun,
} from '@/lib/runtime/approval-work';
import { channelAction } from '@/lib/runtime/channels/registry';
import { isCommitmentTool } from '@/lib/runtime/follow-ups/types';
import { introductionDisclosureFailure } from '@/lib/runtime/introductions/disclosure';
import { INTRODUCTION_REVIEW } from '@/lib/runtime/introductions/types';
import { enqueueOutbound } from '@/lib/runtime/outbound/dispatch';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import { routineActionPolicy } from '@/lib/runtime/routines/responses';
import { recordApprovalDecision } from '@/lib/runtime/telemetry';
import { DM_ACTION, replyText } from '@/lib/runtime/x/dm/input';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { actionIntents, agents, audit, policyDecisions, recipientConsents } from '@/lib/schema';

export async function persistConsentRequirements(
  actor: string,
  agentId: string,
  consentRequiredTools: ConsentScope[],
) {
  return db().transaction(async (tx) => {
    const agent = (
      await tx
        .update(agents)
        .set({ consentRequiredTools })
        .where(eq(agents.id, agentId))
        .returning({ name: agents.name })
    ).at(0);
    if (!agent) return { error: 'Agent not found.' };
    await tx
      .insert(audit)
      .values({ actor, action: `Changed recipient consent requirements for ${agent.name}` });
    return { message: 'Consent requirements saved.' };
  });
}

/** Record the recipient's decision and evidence. */
export async function recordConsent(input: {
  actor: string;
  agentId: string;
  recipient: string;
  scope: ConsentScope;
  evidence: string;
  granted: boolean;
}) {
  const { actor, agentId, scope, evidence, granted } = input;
  return db().transaction(async (tx) => {
    const agent = (
      await tx
        .select({ id: agents.id, name: agents.name })
        .from(agents)
        .where(eq(agents.id, agentId))
        .for('update')
    ).at(0);
    if (!agent) return { error: 'Agent not found.' };
    await tx
      .insert(recipientConsents)
      .values(input)
      .onConflictDoUpdate({
        target: [
          recipientConsents.agentId,
          recipientConsents.recipient,
          recipientConsents.scope,
          recipientConsents.introductionId,
        ],
        set: { granted, evidence, actor, updatedAt: new Date() },
      });
    await tx.insert(audit).values({
      actor,
      action: `${granted ? 'Granted' : 'Revoked'} ${scope} consent for ${agent.name}`,
    });
    return { message: granted ? 'Consent recorded.' : 'Consent revoked.' };
  });
}

type ReviewDecision = 'approved' | 'rejected';
type ReviewResult = { error: string } | { message: string };

export async function persistChannelGrant(
  actor: string,
  agentId: string,
  type: string,
  enabled: boolean,
) {
  const action = channelAction(type)?.action;
  if (!action || action.usesProviderGrant || type === DM_ACTION || type.startsWith('treg.'))
    return { error: 'Choose a valid channel action.' };
  return persistAgentToolGrant(actor, agentId, type, enabled, 'Channel permission saved.');
}

export function persistFeedGrant(actor: string, agentId: string, enabled: boolean) {
  return persistAgentToolGrant(actor, agentId, 'social.feed', enabled, 'Feed permission saved.');
}

export function persistBrowserTaskGrant(actor: string, agentId: string, enabled: boolean) {
  return persistAgentToolGrant(
    actor,
    agentId,
    'browser.task',
    enabled,
    'Browsing permission saved.',
  );
}

export async function persistCommitmentGrant(
  actor: string,
  agentId: string,
  type: string,
  enabled: boolean,
) {
  if (!isCommitmentTool(type)) return { error: 'Choose a valid commitment tool.' };
  return persistAgentToolGrant(actor, agentId, type, enabled, 'Commitment permission saved.');
}

async function persistAgentToolGrant(
  actor: string,
  agentId: string,
  type: string,
  enabled: boolean,
  message: string,
) {
  return db().transaction(async (tx) => {
    const found = await applyToolGrants(tx, actor, agentId, { [type]: enabled });
    return found ? { message } : { error: 'Agent not found.' };
  });
}

/** Allow or stop allowing tools inside the caller's transaction, recording only real changes. */
export async function applyToolGrants(
  tx: Tx,
  actor: string,
  agentId: string,
  grants: Record<string, boolean>,
) {
  const agent = await lockApprovalAgent(tx, agentId);
  if (!agent) return false;
  const tools = new Set(agent.enabledTools);
  const changes = Object.entries(grants).filter(([type, enabled]) => enabled !== tools.has(type));
  if (!changes.length) return true;
  for (const [type, enabled] of changes) {
    if (enabled) tools.add(type);
    else tools.delete(type);
  }
  await tx
    .update(agents)
    .set({ enabledTools: [...tools] })
    .where(eq(agents.id, agentId));
  await tx.insert(audit).values(
    changes.map(([type, enabled]) => ({
      actor,
      action: `${enabled ? 'Enabled' : 'Disabled'} ${type} for ${agent.name}`,
    })),
  );
  return true;
}

export async function reviewProposedAction(
  actor: string,
  agentId: string,
  intentId: string,
  reviewStatus: ReviewDecision,
  options: {
    dmReview?: { threadId: string; draft: string };
    editedPayload?: Record<string, unknown>;
    note?: string | null;
  } = {},
): Promise<ReviewResult> {
  requirePrincipalScope('operate');
  const result = await db().transaction(async (tx) => {
    const agent = await lockApprovalAgent(tx, agentId);
    if (!agent) return { error: 'Agent not found.' };
    const intent = (
      await tx
        .select()
        .from(actionIntents)
        .where(and(eq(actionIntents.id, intentId), eq(actionIntents.agentId, agentId)))
        .for('update')
    ).at(0);
    if (
      intent &&
      (intent.movedToManualReview || (intent.actionType === 'x.reply' && agent.manualXReplyReview))
    )
      return { error: 'Review this draft in X Reply Review.' };
    if (intent?.reviewStatus !== 'pending') {
      return { error: 'This proposal is no longer awaiting review.' };
    }

    if (
      intent.actionType === DM_ACTION &&
      (options.editedPayload || options.dmReview?.threadId !== intent.payload.threadId)
    )
      return { error: 'Review this private reply in its X DM thread.' };
    if (options.dmReview && intent.actionType !== DM_ACTION) return { error: 'Choose a DM reply.' };
    const now = new Date();
    if (intent.reviewExpiresAt && intent.reviewExpiresAt <= now) {
      await expireApproval(tx, agent, intent, now);
      return {
        outcome: { error: 'This proposal expired and was rejected.' },
        runId: intent.runId,
        decision: 'rejected' as const,
      };
    }

    const approved = reviewStatus === 'approved';
    if (approved && !intent.sessionId) {
      const response = await routineActionPolicy(tx, {
        agentId,
        type: intent.actionType,
        runId: intent.runId,
        targetRunId: intent.toolTargetRunId,
        payload: intent.payload,
      });
      if (response.error) return { error: response.error };
      const { discoveryApprovalBlockReason } =
        await import('@/lib/runtime/x/discovery-filters/server');
      const stale = await discoveryApprovalBlockReason(tx, intent, now);
      if (stale) return { error: stale };
    }
    if (approved && options.editedPayload && ['x.follow', 'x.unfollow'].includes(intent.actionType))
      return { error: 'A relationship change must be approved as proposed.' };
    if (approved && intent.actionType === EMAIL_INTRODUCTION_ACTION && options.editedPayload) {
      return { error: 'Changing the email requires a new introduction and fresh consent.' };
    }
    const payload =
      approved && options.editedPayload
        ? {
            ...intent.payload,
            ...(typeof intent.payload.draft === 'string' &&
            options.editedPayload.draft !== undefined
              ? { originalDraft: intent.payload.originalDraft ?? intent.payload.draft }
              : {}),
            ...options.editedPayload,
          }
        : intent.payload;
    let approvalDecision: 'allow' | 'suppressed' = 'suppressed';
    if (approved && intent.actionType === INTRODUCTION_REVIEW) {
      if (options.editedPayload) {
        return { error: 'Changing the draft requires a new introduction and fresh consent.' };
      }
      const error = await introductionDisclosureFailure(tx, intent);
      if (error) {
        await tx.insert(policyDecisions).values({
          agentId,
          intentId,
          actionType: intent.actionType,
          decision: 'deny',
          reasons: [error],
          actor,
        });
        return { error };
      }
    } else if (approved) {
      const ctx = await loadPolicyContext(agentId, actor, intent.runId, tx, {
        sessionId: intent.sessionId ?? undefined,
      });
      if (!ctx) return { error: 'Agent not found.' };
      if (ctx.lifecycle === 'shadow' && channelAction(intent.actionType)?.action.reviewInShadow) {
        return {
          error: `Switch the agent to Live before approving this ${intent.actionType === X_POST_ACTION ? 'post' : 'reply'}.`,
        };
      }
      const consent = await recipientConsentFailure(
        tx,
        agentId,
        intent.actionType,
        intent.recipients,
        ctx.consentRequiredTools,
        payload,
      );
      const policy = evaluateCandidate(
        ctx,
        {
          type: intent.actionType,
          toolStage: intent.toolStage ?? undefined,
          toolTargetRunId: intent.toolTargetRunId ?? undefined,
          idempotencyKey: intent.idempotencyKey,
          payload,
          recipients: intent.recipients,
        },
        consent,
        false,
        { skipApproval: true },
      );
      if (
        policy.decision === 'deny' ||
        (intent.actionType === EMAIL_INTRODUCTION_ACTION && policy.decision !== 'allow')
      ) {
        await tx.insert(policyDecisions).values({
          agentId,
          runId: intent.runId,
          sessionId: intent.sessionId,
          actionType: intent.actionType,
          decision: policy.decision,
          reasons: policy.reasons,
          intentId,
          actor,
        });
        return { error: policy.reasons.join(' ') };
      }
      approvalDecision = policy.decision === 'allow' ? 'allow' : 'suppressed';
      if (approvalDecision === 'allow') {
        const error = await channelAction(intent.actionType)?.action.validateApproval?.(tx, {
          ...intent,
          payload,
        });
        if (error) return { error };
      }
    }

    const reason = approved
      ? options.editedPayload
        ? 'Administrator approved this proposal with edits.'
        : 'Administrator approved this proposal.'
      : 'Administrator rejected this proposal.';
    if (approved && options.dmReview) {
      await tx.execute(sql`UPDATE x_dm_messages SET draft=${replyText(options.dmReview.draft)}
        WHERE intent_id=${intent.id} AND agent_id=${agentId} AND thread_id=${options.dmReview.threadId}`);
    }
    await recordApprovalReviews(tx, [intent], {
      actor,
      agentName: agent.name,
      status: reviewStatus,
      reason,
      now,
      payload,
      note: options.note,
      decision: approved ? approvalDecision : 'deny',
    });

    if (approved && approvalDecision === 'allow') {
      const queued = await enqueueOutbound(
        tx,
        { ...intent, payload, reviewStatus: 'approved', decision: approvalDecision },
        actor,
      );
      if (intent.actionType === EMAIL_INTRODUCTION_ACTION && !queued) {
        throw new Error('Approved email introduction could not be queued.');
      }
    }

    const settled = intent.runId && (await settleApprovalRun(tx, agent, intent.runId, actor));
    return {
      outcome: {
        message: approved
          ? approvalDecision === 'allow'
            ? 'Approved. It goes out shortly.'
            : 'Proposal approved.'
          : settled === 'ended'
            ? 'Rejected, and the run ended.'
            : 'Rejected.',
      },
      runId: intent.runId,
      decision: reviewStatus,
    };
  });

  if (result.error) return { error: result.error };
  if (!result.outcome) throw new Error('Review returned no outcome.');
  recordApprovalDecision({ intentId, agentId, runId: result.runId, decision: result.decision });
  return result.outcome;
}

export async function reviewProposedActionsBulk(
  actor: string,
  items: { agentId: string; intentId: string }[],
  reviewStatus: ReviewDecision,
) {
  if (items.length === 0) return { error: 'Select at least one proposal.' as const };
  if (items.length > approvalReviewLimit) {
    return { error: `Review at most ${approvalReviewLimit} proposals at once.` };
  }

  const settled = await Promise.allSettled(
    items.map(({ agentId, intentId }) =>
      reviewProposedAction(actor, agentId, intentId, reviewStatus),
    ),
  );
  const outcomes = settled.map((result, index) => {
    const intentId = items[index].intentId;
    if (result.status === 'rejected') {
      return { intentId, ok: false, message: 'Review could not be saved. Please retry.' };
    }
    if ('error' in result.value) return { intentId, ok: false, message: result.value.error };
    return { intentId, ok: true, message: result.value.message };
  });
  const succeeded = outcomes.filter((row) => row.ok).length;
  const failed = outcomes.length - succeeded;
  return {
    message: failed
      ? `${succeeded} succeeded, ${failed} failed. ${outcomes.find((row) => !row.ok)?.message ?? ''}`
      : `${succeeded} request${succeeded === 1 ? '' : 's'} ${reviewStatus}.`,
    outcomes,
  };
}
