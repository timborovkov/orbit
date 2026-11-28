import { createHash } from 'node:crypto';

import { and, eq, inArray, sql } from 'drizzle-orm';

import type { Db, Tx } from '@/lib/db';
import type { ActionIntent, OutboundRow } from '@/lib/runtime/channels/types';
import { extractEmailAddress, sendingDomainMatches } from '@/lib/runtime/email/headers';
import { sendingEmailDomain } from '@/lib/runtime/email/settings';
import { createResendTransport, type EmailTransport } from '@/lib/runtime/email/transport';
import {
  assignedRecipientForProposal,
  introductionBindingFailure,
  introductionConsents,
  introductionDraft,
  introductionParties,
} from '@/lib/runtime/introductions/disclosure';
import {
  INTRODUCTION_DISMISSED_REASON,
  introductionEmailAddress,
} from '@/lib/runtime/introductions/types';
import { lockPeople } from '@/lib/runtime/people/identity';
import {
  emailMailboxes,
  emailMessages,
  introductionProposals,
  personIdentities,
} from '@/lib/schema';

type Proposal = typeof introductionProposals.$inferSelect;
export async function introductionEmailState(store: Db | Tx, proposal: Proposal) {
  const parties = introductionParties(proposal);
  const assigned = await assignedRecipientForProposal(store, proposal);
  if (assigned?.error) return { reason: assigned.error };
  const evidence = await store
    .selectDistinct({
      personId: personIdentities.personId,
      identityId: personIdentities.id,
      revision: personIdentities.revision,
      address: personIdentities.identityKey,
    })
    .from(personIdentities)
    .innerJoin(emailMessages, eq(emailMessages.personIdentityId, personIdentities.id))
    .where(
      and(
        eq(personIdentities.channel, 'email'),
        eq(emailMessages.agentId, proposal.agentId),
        eq(personIdentities.identityKey, sql`person_email_key(${emailMessages.sender})`),
        inArray(
          personIdentities.personId,
          parties
            .filter(({ sourceKind }) => sourceKind !== 'assignment')
            .map(({ personId }) => personId),
        ),
      ),
    );
  const bindings = parties.map(({ personId, sourceKind }) =>
    sourceKind === 'assignment' && assigned?.binding
      ? [assigned.binding]
      : evidence.filter(
          (row) =>
            row.personId === personId &&
            (!assigned || introductionEmailAddress.safeParse(row.address).success),
        ),
  );
  const [[first], [second]] = bindings;
  if (assigned?.binding && (!first || bindings[0].length !== 1)) {
    return bindings[0].length > 1
      ? {
          reason:
            'Multiple email identities from this agent’s own interactions are linked to the other participant. Review the identity links in People.',
        }
      : {
          needsParticipantEmail: true,
          reason: 'Link one email identity backed by inbound email received by this agent.',
        };
  }
  if (
    bindings.some((matches) => matches.length !== 1) ||
    !first ||
    !second ||
    first.address === second.address ||
    [first, second].some(({ address }) => !introductionEmailAddress.safeParse(address).success)
  )
    return {
      reason: assigned?.binding
        ? 'The email introduction requires two distinct, valid email addresses. Review the identity links in People.'
        : 'Each person needs one distinct email address from this agent’s own interactions.',
    };

  const payload = {
    introductionId: proposal.id,
    subject: `Introduction: ${parties[0].name} and ${parties[1].name}`,
    draft: introductionDraft(proposal),
    to: [first.address, second.address],
  };
  const digest = createHash('sha256')
    .update(JSON.stringify({ payload, parties, bindings }))
    .digest('hex');
  return { disclosure: { ...payload, digest } };
}

export async function introductionEmailDisclosure(store: Db | Tx, proposal: Proposal) {
  return (await introductionEmailState(store, proposal)).disclosure ?? null;
}

type ReviewDraft = Pick<ActionIntent, 'id' | 'agentId' | 'payload' | 'recipients'>;

async function validatedIntroduction(store: Db | Tx, intent: ReviewDraft) {
  const [proposal] = await store
    .select()
    .from(introductionProposals)
    .where(
      and(
        eq(introductionProposals.reviewIntentId, intent.id),
        eq(introductionProposals.agentId, intent.agentId),
      ),
    );
  if (!proposal || proposal.disclosureVersion !== 2) {
    return { error: 'Email introductions require fresh consent to the email disclosure.' };
  }
  if (proposal.dismissedAt) return { error: INTRODUCTION_DISMISSED_REASON };
  const failure = await introductionBindingFailure(store, proposal);
  if (failure) return { error: failure };
  const disclosure = await introductionEmailDisclosure(store, proposal);
  if (
    !disclosure ||
    intent.payload.introductionId !== proposal.id ||
    intent.payload.subject !== disclosure.subject ||
    intent.payload.draft !== disclosure.draft ||
    intent.payload.digest !== disclosure.digest ||
    JSON.stringify(intent.payload.to) !== JSON.stringify(disclosure.to) ||
    JSON.stringify(intent.recipients) !== JSON.stringify(disclosure.to)
  ) {
    return { error: 'The introduction draft or addresses changed. Create a new introduction.' };
  }
  const decisions = await introductionConsents(store, proposal);
  if (
    !introductionParties(proposal).every(({ personId }) =>
      decisions.some(
        (decision) =>
          decision.recipient === personId &&
          decision.scope === 'introduce' &&
          decision.granted &&
          decision.introductionDecision === 'agreed' &&
          decision.disclosureDigest === disclosure.digest,
      ),
    )
  ) {
    return { error: 'Both people must currently agree to the exact email disclosure.' };
  }
  return { disclosure };
}

export async function emailIntroductionReviewFailure(store: Db | Tx, intent: ReviewDraft) {
  return (await validatedIntroduction(store, intent)).error;
}

async function introductionMailbox(tx: Tx, agentId: string) {
  const [mailbox] = await tx
    .select()
    .from(emailMailboxes)
    .where(eq(emailMailboxes.agentId, agentId))
    .for('update');
  return mailbox?.enabled ? mailbox : null;
}

export async function validateIntroductionApproval(tx: Tx, intent: ActionIntent) {
  await lockPeople(tx);
  const failure = await emailIntroductionReviewFailure(tx, intent);
  if (failure) return failure;
  if (!(await introductionMailbox(tx, intent.agentId))) {
    return 'Enable the agent mailbox before approving an email introduction.';
  }
}

export async function prepareIntroductionDelivery(
  tx: Tx,
  outbound: OutboundRow,
  intent: ActionIntent,
  transport?: EmailTransport,
  configuredDomain = process.env.RESEND_SENDING_DOMAIN,
) {
  await lockPeople(tx);
  const result = await validatedIntroduction(tx, intent);
  if (result.error !== undefined) return { error: result.error };
  const { disclosure } = result;
  if (outbound.body !== disclosure.draft || outbound.idempotencyKey !== intent.idempotencyKey) {
    return { error: 'The queued email differs from the approved introduction.' };
  }
  const mailbox = await introductionMailbox(tx, intent.agentId);
  if (!mailbox) return { error: 'Agent mailbox is disabled.' };
  const domain = sendingEmailDomain(configuredDomain);
  if (
    !introductionEmailAddress.safeParse(mailbox.address).success ||
    extractEmailAddress(mailbox.address) !== mailbox.address ||
    (Boolean(configuredDomain?.trim()) && !domain) ||
    !sendingDomainMatches(mailbox.address, domain)
  )
    return { error: 'Mailbox address is not on the configured sending domain.' };

  const apiKey = process.env.RESEND_API_KEY?.trim();
  const activeTransport = transport ?? (apiKey ? createResendTransport(apiKey) : null);
  if (!activeTransport) return { error: 'Resend API key is not configured on the worker.' };
  return {
    recipients: disclosure.to,
    send: (signal: AbortSignal) =>
      activeTransport.send(
        {
          from: mailbox.address,
          to: disclosure.to,
          subject: disclosure.subject,
          text: disclosure.draft,
          headers: {},
          idempotencyKey: outbound.idempotencyKey,
        },
        signal,
      ),
  };
}
