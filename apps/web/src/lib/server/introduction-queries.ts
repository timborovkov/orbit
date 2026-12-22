import 'server-only';

import { and, desc, eq, inArray, or } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { channelItemHref } from '@/lib/runtime/channels/registry';
import { introductionEmailState } from '@/lib/runtime/email/introduction';
import {
  introductionBindingFailure,
  introductionConsents,
  introductionDelivered,
  introductionParties,
} from '@/lib/runtime/introductions/disclosure';
import { INTRODUCTION_REVIEW } from '@/lib/runtime/introductions/types';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import { X_PROVIDER } from '@/lib/runtime/x/types';
import {
  actionIntents,
  agents,
  emailMailboxes,
  introductionProposals,
  outboundActions,
  sourceEvents,
} from '@/lib/schema';

const pageSize = 40;

export async function listIntroductions(page: number) {
  await requireAdmin();
  const rows = await db()
    .select({
      id: introductionProposals.id,
      first: introductionProposals.firstDisclosure,
      second: introductionProposals.secondDisclosure,
      agentName: agents.name,
      createdAt: introductionProposals.createdAt,
      dismissedAt: introductionProposals.dismissedAt,
    })
    .from(introductionProposals)
    .innerJoin(agents, eq(agents.id, introductionProposals.agentId))
    .orderBy(desc(introductionProposals.createdAt), desc(introductionProposals.id))
    .limit(pageSize + 1)
    .offset((page - 1) * pageSize);
  return {
    rows: rows.slice(0, pageSize).map(({ first, second, ...row }) => ({
      ...row,
      names: [first.name, second.name],
    })),
    hasOlder: rows.length > pageSize,
  };
}

/** The newest introductions someone is part of. */
export async function listPersonIntroductions(personId: string) {
  await requireAdmin();
  const rows = await db()
    .select({
      id: introductionProposals.id,
      firstPersonId: introductionProposals.firstPersonId,
      first: introductionProposals.firstDisclosure,
      second: introductionProposals.secondDisclosure,
      agentName: agents.name,
      dismissedAt: introductionProposals.dismissedAt,
    })
    .from(introductionProposals)
    .innerJoin(agents, eq(agents.id, introductionProposals.agentId))
    .where(
      or(
        eq(introductionProposals.firstPersonId, personId),
        eq(introductionProposals.secondPersonId, personId),
      ),
    )
    .orderBy(desc(introductionProposals.createdAt), desc(introductionProposals.id))
    .limit(pageSize);
  return rows.map(({ firstPersonId, first, second, ...row }) => ({
    ...row,
    other: firstPersonId === personId ? second.name : first.name,
  }));
}

export async function getIntroduction(id: string) {
  await requireAdmin();
  return db().transaction(
    async (store) => {
      const [row] = await store
        .select({
          proposal: introductionProposals,
          agentName: agents.name,
          delivery: {
            status: outboundActions.status,
            providerMessageId: outboundActions.providerMessageId,
            reason: outboundActions.reason,
          },
          approval: {
            draft: actionIntents.payload,
            status: actionIntents.reviewStatus,
            expiresAt: actionIntents.reviewExpiresAt,
            note: actionIntents.reviewNote,
          },
        })
        .from(introductionProposals)
        .innerJoin(agents, eq(agents.id, introductionProposals.agentId))
        .leftJoin(
          actionIntents,
          and(
            eq(actionIntents.id, introductionProposals.reviewIntentId),
            eq(actionIntents.agentId, introductionProposals.agentId),
            inArray(actionIntents.actionType, [INTRODUCTION_REVIEW, EMAIL_INTRODUCTION_ACTION]),
          ),
        )
        .leftJoin(
          outboundActions,
          and(
            eq(outboundActions.agentId, introductionProposals.agentId),
            eq(outboundActions.intentId, introductionProposals.reviewIntentId),
            eq(outboundActions.actionType, EMAIL_INTRODUCTION_ACTION),
          ),
        )
        .where(eq(introductionProposals.id, id));
      if (!row) return null;

      const { proposal, agentName, approval, delivery } = row;
      const assigned = proposal.secondDisclosure.sourceKind === 'assignment';
      const [decisions, bindingFailure, email, posts, mailboxes] = await Promise.all([
        introductionConsents(store, proposal),
        introductionBindingFailure(store, proposal),
        proposal.disclosureVersion === 2 ? introductionEmailState(store, proposal) : null,
        assigned && proposal.firstDisclosure.sourceKind === 'event'
          ? store
              .select({ text: sourceEvents.text, postId: sourceEvents.providerEventId })
              .from(sourceEvents)
              .where(
                and(
                  eq(sourceEvents.agentId, proposal.agentId),
                  eq(sourceEvents.id, proposal.firstDisclosure.sourceId),
                  eq(sourceEvents.provider, X_PROVIDER),
                ),
              )
          : [],
        assigned
          ? store
              .select({ address: emailMailboxes.address })
              .from(emailMailboxes)
              .where(
                and(eq(emailMailboxes.agentId, proposal.agentId), eq(emailMailboxes.enabled, true)),
              )
          : [],
      ]);
      const disclosure = email?.disclosure;
      const parties = introductionParties(proposal).map(({ personId, name, blurb }) => {
        const consent = decisions.find(({ recipient }) => personId === recipient);
        return {
          personId,
          name,
          blurb,
          decision: consent?.introductionDecision ?? ('waiting' as const),
          evidence: consent?.evidence,
          updatedAt: consent?.updatedAt,
        };
      });

      const changed =
        decisions.some(
          (decision) =>
            decision.introductionDecision === 'agreed' &&
            decision.disclosureDigest !== disclosure?.digest,
        ) && proposal.disclosureVersion === 2;
      let status = 'Waiting for consent';
      let blockedReason: string | undefined;
      const negative = parties.find(
        ({ decision }) => decision === 'declined' || decision === 'revoked',
      );
      if (proposal.dismissedAt) {
        status = 'Dismissed';
      } else if (negative) {
        status = delivery?.status === 'sent' ? 'Consent revoked after send' : 'Blocked';
        blockedReason =
          negative.decision === 'revoked'
            ? 'A participant revoked consent.'
            : 'A participant declined the introduction.';
      } else if (bindingFailure && delivery?.status !== 'sent') {
        status = 'Blocked';
        blockedReason = bindingFailure;
      } else if (changed && delivery?.status !== 'sent') {
        status = 'Blocked';
        blockedReason =
          'The email disclosure changed. Create a new introduction and obtain fresh consent.';
      } else if (delivery) {
        status = 'Approved email';
      } else if (proposal.disclosureVersion === 2 && !disclosure) {
        status =
          email?.needsParticipantEmail && posts[0] ? 'Awaiting founder email' : 'Email unavailable';
        blockedReason = email?.reason;
      } else if (approval?.status === 'approved') {
        status = 'Approved draft';
      } else if (
        approval?.note === 'expired' ||
        (approval?.expiresAt && approval.expiresAt <= new Date())
      ) {
        status = 'Review expired';
      } else if (approval?.status === 'rejected') {
        status = 'Draft rejected';
      } else if (approval?.status === 'pending') {
        status = 'Ready for review';
      }

      return {
        id,
        agentName,
        parties,
        status,
        blockedReason,
        agentId: proposal.agentId,
        runId: proposal.runId,
        rationale: proposal.rationale,
        identitiesCurrent: !bindingFailure,
        canAgree:
          !proposal.dismissedAt &&
          (proposal.disclosureVersion === 1 || Boolean(disclosure && !changed)),
        canDismiss: !proposal.dismissedAt && !introductionDelivered(delivery),
        dismissedAt: proposal.dismissedAt,
        dismissedBy: proposal.dismissedBy,
        disclosureDigest: changed ? null : disclosure?.digest,
        emailPreview:
          approval &&
          typeof approval.draft.subject === 'string' &&
          typeof approval.draft.draft === 'string' &&
          Array.isArray(approval.draft.to) &&
          approval.draft.to.every((address): address is string => typeof address === 'string')
            ? {
                subject: approval.draft.subject,
                draft: approval.draft.draft,
                to: approval.draft.to,
              }
            : changed || bindingFailure
              ? null
              : disclosure,
        legacy: proposal.disclosureVersion === 1,
        sourcePost: posts[0]
          ? {
              text: posts[0].text,
              href: channelItemHref(X_PROVIDER, posts[0].postId),
            }
          : null,
        canLinkFounderEmail: status === 'Awaiting founder email',
        privateOptInMessage:
          status === 'Awaiting founder email'
            ? [
                `Hi ${parties[0].name}, would you be open to an email introduction to ${parties[1].name}?`,
                mailboxes[0]
                  ? `If you’re interested, please email ${mailboxes[0].address} from the address you’d like to use.`
                  : 'If you’re interested, please let me know here and I’ll follow up about email.',
                'You’ll be able to review the exact introduction and both visible email addresses before deciding whether to agree.',
              ].join(' ')
            : null,
        delivery,
        reviewStatus: approval?.status,
        draft: typeof approval?.draft.draft === 'string' ? approval.draft.draft : null,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
