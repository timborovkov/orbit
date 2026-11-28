import { and, eq } from 'drizzle-orm';

import type { Db, Tx } from '@/lib/db';
import { internalPersonName, introductionEmailAddress } from '@/lib/runtime/introductions/types';
import {
  agentIntroductionRecipients,
  people,
  personEmailConfirmations,
  personIdentities,
} from '@/lib/schema';

export const currentEmailConfirmation = and(
  eq(personEmailConfirmations.identityId, personIdentities.id),
  eq(personEmailConfirmations.personId, personIdentities.personId),
  eq(personEmailConfirmations.identityRevision, personIdentities.revision),
  eq(personEmailConfirmations.address, personIdentities.identityKey),
  eq(personIdentities.channel, 'email'),
);

export async function loadIntroductionRecipient(store: Db | Tx, agentId: string) {
  const [row] = await store
    .select({
      assignment: agentIntroductionRecipients,
      name: people.internalName,
      revision: personEmailConfirmations.identityRevision,
    })
    .from(agentIntroductionRecipients)
    .innerJoin(people, eq(people.id, agentIntroductionRecipients.personId))
    .leftJoin(personIdentities, eq(personIdentities.id, agentIntroductionRecipients.identityId))
    .leftJoin(
      personEmailConfirmations,
      and(
        currentEmailConfirmation,
        eq(personEmailConfirmations.personId, agentIntroductionRecipients.personId),
        eq(personEmailConfirmations.id, agentIntroductionRecipients.confirmationId),
        eq(personEmailConfirmations.address, agentIntroductionRecipients.address),
      ),
    )
    .where(eq(agentIntroductionRecipients.agentId, agentId));
  if (!row) return null;
  const { assignment, name, revision } = row;
  const profile =
    name &&
    internalPersonName.safeParse(name).success &&
    assignment.identityId &&
    revision !== null &&
    introductionEmailAddress.safeParse(assignment.address).success
      ? {
          personId: assignment.personId,
          name,
          identityId: assignment.identityId,
          identityRevision: revision,
          sourceKind: 'assignment' as const,
          sourceId: assignment.id,
        }
      : null;
  return { assignment, name, profile };
}
