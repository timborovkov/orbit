import { and, eq } from 'drizzle-orm';

import type { Db, Tx } from '@/lib/db';
import { observedProfiles } from '@/lib/runtime/introductions/profiles';
import { loadIntroductionRecipient } from '@/lib/runtime/introductions/recipient';
import {
  INTRODUCTION_DISMISSED_REASON,
  INTRODUCTION_REVIEW,
} from '@/lib/runtime/introductions/types';
import { lockPeople } from '@/lib/runtime/people/identity';
import {
  type actionIntents,
  introductionProposals,
  type outboundActions,
  recipientConsents,
} from '@/lib/schema';

type Proposal = typeof introductionProposals.$inferSelect;
type Intent = typeof actionIntents.$inferSelect;

export function introductionDelivered(
  delivery:
    Pick<typeof outboundActions.$inferSelect, 'status' | 'providerMessageId'> | null | undefined,
) {
  return delivery?.status === 'sent' || Boolean(delivery?.providerMessageId);
}

export function introductionParties(proposal: Proposal) {
  return [
    { ...proposal.firstDisclosure, personId: proposal.firstPersonId },
    { ...proposal.secondDisclosure, personId: proposal.secondPersonId },
  ] as const;
}

export function introductionDraft(proposal: Proposal) {
  const [first, second] = introductionParties(proposal);
  return [
    `Hello ${first.name} and ${second.name},`,
    '',
    `I'd like to introduce you to each other.`,
    '',
    `${first.name} — ${first.blurb}`,
    `${second.name} — ${second.blurb}`,
  ].join('\n');
}

export async function introductionConsents(store: Db | Tx, proposal: Proposal) {
  return store
    .select()
    .from(recipientConsents)
    .where(
      and(
        eq(recipientConsents.agentId, proposal.agentId),
        eq(recipientConsents.introductionId, proposal.id),
      ),
    );
}

export async function assignedRecipientForProposal(store: Db | Tx, proposal: Proposal) {
  const [, assigned] = introductionParties(proposal);
  if (assigned.sourceKind !== 'assignment') return null;
  const recipient = await loadIntroductionRecipient(store, proposal.agentId);
  if (recipient?.assignment.id !== assigned.sourceId) {
    return {
      error:
        'The agent’s introduction recipient was removed or changed. Create a new introduction.',
    };
  }
  const profile = recipient.profile;
  if (
    !profile ||
    profile.personId !== assigned.personId ||
    profile.identityId !== assigned.identityId ||
    profile.identityRevision !== assigned.identityRevision ||
    profile.name !== assigned.name
  ) {
    return {
      error:
        'The assigned recipient’s confirmed email identity changed. Check who the agent introduces people to on its Abilities page and create a new introduction.',
    };
  }
  return {
    binding: {
      personId: profile.personId,
      identityId: profile.identityId,
      revision: profile.identityRevision,
      address: recipient.assignment.address,
    },
  };
}

export async function introductionBindingFailure(store: Db | Tx, proposal: Proposal) {
  const assigned = await assignedRecipientForProposal(store, proposal);
  if (assigned?.error) return assigned.error;
  const parties = introductionParties(proposal).filter(
    ({ sourceKind }) => sourceKind !== 'assignment',
  );
  const current = await observedProfiles(store, proposal.agentId, {
    personIds: parties.map(({ personId }) => personId),
    sourceIds: parties.map(({ sourceId }) => sourceId),
  });
  const valid = parties.every((party) =>
    current.some(
      (profile) =>
        profile.personId === party.personId &&
        profile.identityId === party.identityId &&
        profile.identityRevision === party.identityRevision &&
        profile.sourceKind === party.sourceKind &&
        profile.sourceId === party.sourceId &&
        profile.name === party.name,
    ),
  );
  return valid ? null : 'A People identity or its source changed. Create a new introduction.';
}

export function hasBothAgreements(
  proposal: Proposal,
  decisions: Awaited<ReturnType<typeof introductionConsents>>,
) {
  return introductionParties(proposal).every(({ personId }) =>
    decisions.some(
      ({ recipient, introductionDecision }) =>
        recipient === personId && introductionDecision === 'agreed',
    ),
  );
}

function matchesRecipients(proposal: Proposal, recipients: string[]) {
  return (
    recipients.length === 2 &&
    recipients.includes(proposal.firstPersonId) &&
    recipients.includes(proposal.secondPersonId)
  );
}

/** Validate a legacy review-only draft while holding the agent lock. */
export async function introductionDisclosureFailure(tx: Tx, intent: Intent) {
  if (intent.actionType !== INTRODUCTION_REVIEW) return null;
  await lockPeople(tx);
  const [proposal] = await tx
    .select()
    .from(introductionProposals)
    .where(
      and(
        eq(introductionProposals.reviewIntentId, intent.id),
        eq(introductionProposals.agentId, intent.agentId),
      ),
    );
  if (!proposal || !matchesRecipients(proposal, intent.recipients)) {
    return 'The introduction recipients do not match the proposal.';
  }
  if (proposal.dismissedAt) return INTRODUCTION_DISMISSED_REASON;
  const draft = introductionDraft(proposal);
  if (intent.payload.introductionId !== proposal.id || intent.payload.draft !== draft) {
    return 'The introduction draft or recipients changed after consent.';
  }
  if (!hasBothAgreements(proposal, await introductionConsents(tx, proposal))) {
    return 'Both people must currently agree to this introduction.';
  }
  return introductionBindingFailure(tx, proposal);
}
