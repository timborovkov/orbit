import 'server-only';

import { and, eq } from 'drizzle-orm';

import { db } from '@/lib/db';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import {
  currentEmailConfirmation,
  loadIntroductionRecipient,
} from '@/lib/runtime/introductions/recipient';
import { internalPersonName, introductionEmailAddress } from '@/lib/runtime/introductions/types';
import { lockPeople } from '@/lib/runtime/people/identity';
import { postToMission } from '@/lib/runtime/sessions/store';
import {
  agentIntroductionRecipients,
  audit,
  people,
  personEmailConfirmations,
  personIdentities,
} from '@/lib/schema';

export async function persistIntroductionRecipient(
  actor: string,
  agentId: string,
  selection: { personId: string; identityId: string; confirmationId: string } | null,
) {
  return db().transaction(async (tx) => {
    const agent = await lockApprovalAgent(tx, agentId);
    if (!agent) return { error: 'Agent not found.' };
    await lockPeople(tx);
    const current = await loadIntroductionRecipient(tx, agentId);
    if (selection) {
      const [email] = await tx
        .select({ confirmation: personEmailConfirmations, name: people.internalName })
        .from(personEmailConfirmations)
        .innerJoin(personIdentities, currentEmailConfirmation)
        .innerJoin(people, eq(people.id, personEmailConfirmations.personId))
        .where(
          and(
            eq(personEmailConfirmations.personId, selection.personId),
            eq(personEmailConfirmations.identityId, selection.identityId),
            eq(personEmailConfirmations.id, selection.confirmationId),
          ),
        );
      if (
        !email ||
        !internalPersonName.safeParse(email.name).success ||
        !introductionEmailAddress.safeParse(email.confirmation.address).success
      ) {
        return {
          error: 'This person’s email confirmation changed. Choose a currently confirmed email.',
        };
      }
      if (current?.profile && current.assignment.confirmationId === selection.confirmationId)
        return { message: 'Introduction recipient saved.' };
      const values = { ...selection, address: email.confirmation.address };
      const [assigned] = await tx
        .insert(agentIntroductionRecipients)
        .values({ agentId, ...values })
        .onConflictDoUpdate({
          target: agentIntroductionRecipients.agentId,
          set: { ...values, id: crypto.randomUUID() },
        })
        .returning({ id: agentIntroductionRecipients.id });
      await postToMission(tx, agentId, {
        key: `introduction.recipient:${assigned.id}`,
        source: 'orbit',
        type: 'introduction.recipient',
        body: `Your administrator chose the person you introduce others to: ${email.name}, People ID ${selection.personId}. Use propose_introduction when someone you know is a good match. Earlier proposals to another recipient no longer hold.`,
      });
    } else {
      if (!current) return { message: 'Introduction recipient removed.' };
      await tx
        .delete(agentIntroductionRecipients)
        .where(eq(agentIntroductionRecipients.agentId, agentId));
      await postToMission(tx, agentId, {
        key: `introduction.recipient:${current.assignment.id}:removed`,
        source: 'orbit',
        type: 'introduction.recipient',
        body: 'Your administrator removed the person you introduced others to. Earlier proposals to them no longer hold.',
      });
    }
    await tx.insert(audit).values({
      actor,
      action: selection
        ? `Assigned person ${selection.personId} as introduction recipient for agent ${agentId}`
        : `Removed introduction recipient for agent ${agentId}`,
    });
    return {
      message: selection ? 'Introduction recipient saved.' : 'Introduction recipient removed.',
    };
  });
}
