import { and, desc, eq } from 'drizzle-orm';

import { db, type Tx } from '@/lib/db';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { introductionEmailState } from '@/lib/runtime/email/introduction';
import {
  introductionBindingFailure,
  introductionConsents,
  introductionParties,
} from '@/lib/runtime/introductions/disclosure';
import { observedProfiles } from '@/lib/runtime/introductions/profiles';
import { loadIntroductionRecipient } from '@/lib/runtime/introductions/recipient';
import { PEOPLE_INTRODUCE } from '@/lib/runtime/introductions/types';
import { lockPeople } from '@/lib/runtime/people/identity';
import type { AuthorizedRun, Session } from '@/lib/runtime/sessions/types';
import {
  actionIntents,
  introductionProposals,
  outboundActions,
  policyDecisions,
} from '@/lib/schema';

export interface Match {
  /** A People ID, or the ID of a message or post the person wrote. */
  person: string;
  blurb: string;
}

async function profileOf(tx: Tx, agentId: string, person: string) {
  // The profile shown to the other side then comes from the very message the agent named.
  return (
    (await observedProfiles(tx, agentId, { sourceIds: [person] })).at(0) ??
    (await observedProfiles(tx, agentId, { personIds: [person] })).at(0)
  );
}

/**
 * Record a proposed introduction. `second` is a match between two people the agent knows, or
 * null with the blurb for the recipient an administrator assigned. Nobody is contacted: both
 * people must agree to the exact email, and an administrator must approve it.
 */
export async function recordProposal(
  { session, intentId }: AuthorizedRun,
  assignmentId: string | undefined,
  input: { first: Match; second: Match | { person: null; blurb: string }; rationale: string },
): Promise<{ introductionId: string; status: 'proposed' } | { error: string }> {
  const { agentId } = session;
  return await db().transaction(async (tx) => {
    await lockApprovalAgent(tx, agentId);
    await lockPeople(tx);
    const [existing] = await tx
      .select({ id: introductionProposals.id })
      .from(introductionProposals)
      .where(eq(introductionProposals.id, intentId));
    if (existing) return { introductionId: existing.id, status: 'proposed' as const };

    const block = async (error: string) => {
      const denial = { decision: 'deny' as const, reasons: [error] };
      await tx.update(actionIntents).set(denial).where(eq(actionIntents.id, intentId));
      await tx.insert(policyDecisions).values({
        ...denial,
        agentId,
        sessionId: session.id,
        intentId,
        actionType: PEOPLE_INTRODUCE,
        actor: session.actor,
      });
      return { error };
    };
    const assigned = await loadIntroductionRecipient(tx, agentId);
    if (assigned?.assignment.id !== assignmentId)
      return block('The introduction recipient changed. Look at your tools again.');
    if (assigned && !assigned.profile)
      return block(
        'The assigned introduction recipient needs a current confirmed email. Check who it introduces people to on its Abilities page.',
      );
    const first = await profileOf(tx, agentId, input.first.person);
    const second = input.second.person
      ? await profileOf(tx, agentId, input.second.person)
      : assigned?.profile;
    if (!first || !second)
      return block('Everyone you introduce must have written to you or posted something you saw.');
    if (first.personId === second.personId) return block('Choose two distinct people.');
    const { personId: firstPersonId, ...firstProfile } = first;
    const { personId: secondPersonId, ...secondProfile } = second;
    await tx.insert(introductionProposals).values({
      id: intentId,
      agentId,
      sessionId: session.id,
      firstPersonId,
      secondPersonId,
      firstDisclosure: { ...firstProfile, blurb: input.first.blurb },
      secondDisclosure: { ...secondProfile, blurb: input.second.blurb },
      rationale: input.rationale,
      disclosureVersion: 2,
    });
    return { introductionId: intentId, status: 'proposed' as const };
  });
}

const LISTED = 10;

/** Where the agent's introductions stand, and the exact words each person has to agree to. */
export async function introductionProgress(agentId: Session['agentId'], id?: string) {
  const store = db();
  const rows = await store
    .select({
      proposal: introductionProposals,
      review: actionIntents.reviewStatus,
      note: actionIntents.reviewNote,
      delivery: outboundActions.status,
    })
    .from(introductionProposals)
    .leftJoin(actionIntents, eq(actionIntents.id, introductionProposals.reviewIntentId))
    .leftJoin(outboundActions, eq(outboundActions.intentId, introductionProposals.reviewIntentId))
    .where(
      and(
        eq(introductionProposals.agentId, agentId),
        id ? eq(introductionProposals.id, id) : undefined,
      ),
    )
    .orderBy(desc(introductionProposals.createdAt))
    .limit(LISTED);
  return await Promise.all(
    rows.map(async ({ proposal, review, note, delivery }) => {
      const consents = await introductionConsents(store, proposal);
      const people = introductionParties(proposal).map(({ personId, name, blurb }) => ({
        personId,
        name,
        blurb,
        decision:
          consents.find(({ recipient }) => recipient === personId)?.introductionDecision ??
          'waiting',
      }));
      const open = !proposal.dismissedAt && !delivery;
      const problem = open ? await introductionBindingFailure(store, proposal) : null;
      const email =
        open && !problem && proposal.disclosureVersion === 2
          ? await introductionEmailState(store, proposal)
          : null;
      return {
        introductionId: proposal.id,
        status: proposal.dismissedAt
          ? 'dismissed'
          : people.some(({ decision }) => decision === 'declined' || decision === 'revoked')
            ? 'stopped by a participant'
            : delivery
              ? `email ${delivery}`
              : review
                ? `administrator review ${review}`
                : 'waiting for both people to agree',
        problem: problem ?? email?.reason,
        reviewNote: note,
        people,
        // The addresses it goes to stay out: one of them is private to the administrator.
        email: email?.disclosure && {
          subject: email.disclosure.subject,
          text: email.disclosure.draft,
        },
      };
    }),
  );
}
