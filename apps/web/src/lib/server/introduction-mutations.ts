import 'server-only';

import { and, eq, inArray } from 'drizzle-orm';

import { db, type Tx } from '@/lib/db';
import { lockApprovalAgent, recordApprovalReviews } from '@/lib/runtime/approval-work';
import { introductionEmailDisclosure } from '@/lib/runtime/email/introduction';
import {
  hasBothAgreements,
  introductionBindingFailure,
  introductionConsents,
  introductionDelivered,
  introductionDraft,
} from '@/lib/runtime/introductions/disclosure';
import {
  INTRODUCTION_DISMISSED_REASON,
  INTRODUCTION_REVIEW,
  type IntroductionDecision,
  type PeopleGrant,
} from '@/lib/runtime/introductions/types';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import { lockPeople } from '@/lib/runtime/people/identity';
import { ensureMission, postToMission } from '@/lib/runtime/sessions/store';
import {
  actionIntents,
  agents,
  audit,
  introductionProposals,
  outboundActions,
  policyDecisions,
  recipientConsents,
} from '@/lib/schema';

/** Serialize introduction changes with consent, approval and the provider call. */
export async function lockIntroductionForChange(tx: Tx, introductionId: string) {
  const [owner] = await tx
    .select({ agentId: introductionProposals.agentId })
    .from(introductionProposals)
    .where(eq(introductionProposals.id, introductionId));
  const agent = owner && (await lockApprovalAgent(tx, owner.agentId));
  if (!agent) return null;
  const [proposal] = await tx
    .select()
    .from(introductionProposals)
    .where(
      and(
        eq(introductionProposals.id, introductionId),
        eq(introductionProposals.agentId, agent.id),
      ),
    )
    .for('update');
  return proposal ? { agent, proposal } : null;
}

export async function dismissIntroduction(actor: string, introductionId: string) {
  return db().transaction(async (tx) => {
    const locked = await lockIntroductionForChange(tx, introductionId);
    if (!locked) return { error: 'Introduction not found.' };
    const { agent, proposal } = locked;
    if (proposal.dismissedAt) return { message: 'Introduction already dismissed.' };

    const [review] = proposal.reviewIntentId
      ? await tx
          .select({
            intent: actionIntents,
            delivery: {
              status: outboundActions.status,
              providerMessageId: outboundActions.providerMessageId,
            },
          })
          .from(actionIntents)
          .leftJoin(
            outboundActions,
            and(
              eq(outboundActions.intentId, actionIntents.id),
              eq(outboundActions.agentId, agent.id),
              eq(outboundActions.actionType, EMAIL_INTRODUCTION_ACTION),
            ),
          )
          .where(
            and(
              eq(actionIntents.id, proposal.reviewIntentId),
              eq(actionIntents.agentId, agent.id),
              inArray(actionIntents.actionType, [INTRODUCTION_REVIEW, EMAIL_INTRODUCTION_ACTION]),
            ),
          )
      : [];
    if (introductionDelivered(review?.delivery))
      return { error: 'This introduction was already delivered.' };

    const now = new Date();
    await tx
      .update(introductionProposals)
      .set({ dismissedAt: now, dismissedBy: actor })
      .where(eq(introductionProposals.id, proposal.id));
    await tx.insert(audit).values({ actor, action: `Dismissed introduction ${proposal.id}` });
    if (review?.intent.reviewStatus === 'pending') {
      await recordApprovalReviews(tx, [review.intent], {
        actor,
        agentName: agent.name,
        status: 'rejected',
        reason: INTRODUCTION_DISMISSED_REASON,
        note: INTRODUCTION_DISMISSED_REASON,
        now,
      });
    }
    await postToMission(tx, agent.id, {
      key: `introduction.dismissed:${proposal.id}`,
      source: 'orbit',
      type: 'introduction.dismissed',
      body: `Your administrator dismissed introduction ${proposal.id}. Do not pursue it further.`,
    });
    // Queued deliveries check dismissal under this same lock and record the outbound outcome.
    return { message: 'Introduction dismissed.' };
  });
}

export async function persistPeopleGrant(
  actor: string,
  agentId: string,
  type: PeopleGrant,
  enabled: boolean,
) {
  return db().transaction(async (tx) => {
    const agent = await lockApprovalAgent(tx, agentId);
    if (!agent) return { error: 'Agent not found.' };
    if (agent.enabledTools.includes(type) === enabled)
      return { message: 'People permission saved.' };
    await tx
      .update(agents)
      .set({
        enabledTools: enabled
          ? [...agent.enabledTools, type]
          : agent.enabledTools.filter((tool) => tool !== type),
      })
      .where(eq(agents.id, agentId));
    await tx.insert(audit).values({
      actor,
      action: `${enabled ? 'Enabled' : 'Disabled'} ${type} for ${agent.name}`,
    });
    return { message: 'People permission saved.' };
  });
}

async function prepareReview(
  tx: Tx,
  proposal: typeof introductionProposals.$inferSelect,
  agent: typeof agents.$inferSelect,
  actor: string,
  now: Date,
  disclosure: Awaited<ReturnType<typeof introductionEmailDisclosure>>,
) {
  const actionType = disclosure ? EMAIL_INTRODUCTION_ACTION : INTRODUCTION_REVIEW;
  const sessionId = await ensureMission(tx, agent.id);
  const reasons = ['Both people agreed. An administrator must review this introduction.'];
  const [intent] = await tx
    .insert(actionIntents)
    .values({
      actionType,
      agentId: agent.id,
      // The mission hears of the review and the delivery, whichever session proposed it.
      sessionId,
      idempotencyKey: disclosure
        ? `email-introduction:${proposal.id}`
        : `introduction-review:${proposal.id}`,
      recipients: disclosure?.to ?? [proposal.firstPersonId, proposal.secondPersonId],
      payload: disclosure ?? { introductionId: proposal.id, draft: introductionDraft(proposal) },
      decision: 'needs-approval',
      reasons,
      reviewStatus: 'pending',
      reviewExpiresAt: agent.approvalExpiresAfterHours
        ? new Date(now.getTime() + agent.approvalExpiresAfterHours * 3_600_000)
        : null,
    })
    .returning({ id: actionIntents.id });
  await tx
    .update(introductionProposals)
    .set({ reviewIntentId: intent.id })
    .where(eq(introductionProposals.id, proposal.id));
  await tx.insert(policyDecisions).values({
    intentId: intent.id,
    sessionId,
    actionType,
    agentId: agent.id,
    actor,
    decision: 'needs-approval',
    reasons,
  });
}

export async function recordIntroductionConsent(input: {
  actor: string;
  introductionId: string;
  personId: string;
  decision: IntroductionDecision;
  evidence: string;
  disclosureDigest?: string;
}) {
  return db().transaction(async (tx) => {
    const locked = await lockIntroductionForChange(tx, input.introductionId);
    if (!locked) return { error: 'Introduction not found.' };
    const { agent, proposal } = locked;
    if (proposal.dismissedAt) return { error: INTRODUCTION_DISMISSED_REASON };
    if (![proposal.firstPersonId, proposal.secondPersonId].includes(input.personId)) {
      return { error: 'Choose a person on this introduction.' };
    }

    const decisions = await introductionConsents(tx, proposal);
    const prior = decisions.find(
      ({ recipient }) => recipient === input.personId,
    )?.introductionDecision;
    if (input.decision === prior) return { message: 'Decision already recorded.' };
    const allowed = input.decision === 'revoked' ? prior === 'agreed' : !prior;
    if (!allowed) {
      return { error: 'This consent decision cannot be changed.' };
    }
    let disclosure: Awaited<ReturnType<typeof introductionEmailDisclosure>> = null;
    if (input.decision === 'agreed') {
      await lockPeople(tx);
      const failure = await introductionBindingFailure(tx, proposal);
      if (failure) return { error: failure };
      if (proposal.disclosureVersion === 2) {
        disclosure = await introductionEmailDisclosure(tx, proposal);
        if (
          !disclosure ||
          disclosure.digest !== input.disclosureDigest ||
          decisions.some(
            (decision) =>
              decision.introductionDecision === 'agreed' &&
              decision.disclosureDigest !== disclosure?.digest,
          )
        ) {
          return {
            error:
              'The email disclosure is unavailable or changed. Review the current details and obtain fresh consent.',
          };
        }
      }
    }

    const now = new Date();
    const values = {
      granted: input.decision === 'agreed',
      introductionDecision: input.decision,
      evidence: input.evidence,
      disclosureDigest: disclosure?.digest ?? null,
      actor: input.actor,
      updatedAt: now,
    };
    const [consent] = await tx
      .insert(recipientConsents)
      .values({
        ...values,
        agentId: agent.id,
        scope: 'introduce',
        recipient: input.personId,
        introductionId: proposal.id,
      })
      .onConflictDoUpdate({
        target: [
          recipientConsents.agentId,
          recipientConsents.recipient,
          recipientConsents.scope,
          recipientConsents.introductionId,
        ],
        set: values,
      })
      .returning();

    await tx.insert(audit).values({
      actor: input.actor,
      action: `Recorded ${input.decision} for person ${input.personId} on introduction ${proposal.id}`,
    });
    const complete =
      input.decision === 'agreed' &&
      !proposal.reviewIntentId &&
      hasBothAgreements(proposal, [...decisions, consent]);
    await postToMission(tx, agent.id, {
      key: `introduction.consent:${proposal.id}:${input.personId}:${now.toISOString()}`,
      source: 'orbit',
      type: 'introduction.consent',
      body: `Your administrator recorded the decision of person ${input.personId} on introduction ${proposal.id}: ${input.decision}. ${
        input.decision !== 'agreed'
          ? 'It will not go ahead.'
          : complete
            ? 'Both people agreed. The email now waits for an administrator to approve it.'
            : 'The other person has not agreed yet.'
      }`,
    });
    if (input.decision === 'agreed') {
      if (complete) {
        await prepareReview(tx, proposal, agent, input.actor, now, disclosure);
        return { message: 'Both people agreed. Draft ready for review.' };
      }
      return { message: 'Agreement recorded.' };
    }
    if (proposal.reviewIntentId) {
      const [intent] = await tx
        .select()
        .from(actionIntents)
        .where(
          and(
            eq(actionIntents.id, proposal.reviewIntentId),
            eq(actionIntents.agentId, agent.id),
            inArray(actionIntents.actionType, [INTRODUCTION_REVIEW, EMAIL_INTRODUCTION_ACTION]),
          ),
        )
        .for('update');
      const reason =
        input.decision === 'revoked'
          ? 'A participant revoked consent for this introduction.'
          : 'A participant declined this introduction.';
      if (intent?.reviewStatus === 'pending') {
        await recordApprovalReviews(tx, [intent], {
          actor: input.actor,
          agentName: agent.name,
          status: 'rejected',
          reason,
          now,
          note: reason,
        });
      } else if (intent?.reviewStatus === 'approved') {
        await tx.insert(policyDecisions).values({
          intentId: intent.id,
          actionType: intent.actionType,
          agentId: agent.id,
          actor: input.actor,
          decision: 'deny',
          reasons: [reason],
        });
      }
    }
    return { message: input.decision === 'revoked' ? 'Consent revoked.' : 'Refusal recorded.' };
  });
}
