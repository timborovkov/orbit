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
      await tx
        .insert(agentIntroductionRecipients)
        .values({ agentId, ...values })
        .onConflictDoUpdate({
          target: agentIntroductionRecipients.agentId,
          set: { ...values, id: crypto.randomUUID() },
        });
    } else {
      if (!current) return { message: 'Introduction recipient removed.' };
      await tx
        .delete(agentIntroductionRecipients)
        .where(eq(agentIntroductionRecipients.agentId, agentId));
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
