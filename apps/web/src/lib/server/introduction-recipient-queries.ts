import 'server-only';

import { asc, eq, isNotNull } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import {
  currentEmailConfirmation,
  loadIntroductionRecipient,
} from '@/lib/runtime/introductions/recipient';
import { internalPersonName, introductionEmailAddress } from '@/lib/runtime/introductions/types';
import { people, personEmailConfirmations, personIdentities } from '@/lib/schema';

export async function getIntroductionRecipientSettings(agentId: string) {
  await requireAdmin();
  const store = db();
  const [recipient, emails] = await Promise.all([
    loadIntroductionRecipient(store, agentId),
    store
      .select({
        personId: people.id,
        name: people.internalName,
        identityId: personIdentities.id,
        confirmationId: personEmailConfirmations.id,
        address: personEmailConfirmations.address,
      })
      .from(personEmailConfirmations)
      .innerJoin(personIdentities, currentEmailConfirmation)
      .innerJoin(people, eq(people.id, personIdentities.personId))
      .where(isNotNull(people.internalName))
      .orderBy(asc(people.internalName), asc(personEmailConfirmations.address)),
  ]);
  return {
    selected: recipient
      ? {
          assignmentId: recipient.assignment.id,
          personId: recipient.assignment.personId,
          name: recipient.name,
          address: recipient.assignment.address,
          value: recipient.profile
            ? `${recipient.profile.personId}:${recipient.profile.identityId}:${recipient.assignment.confirmationId}`
            : '',
          valid: Boolean(recipient.profile),
        }
      : null,
    options: emails
      .filter(
        ({ name, address }) =>
          internalPersonName.safeParse(name).success &&
          introductionEmailAddress.safeParse(address).success,
      )
      .map(({ personId, name, identityId, confirmationId, address }) => ({
        label: `${name} · ${address}`,
        value: `${personId}:${identityId}:${confirmationId}`,
      })),
  };
}
