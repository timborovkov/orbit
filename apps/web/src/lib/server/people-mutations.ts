import 'server-only';

import { and, desc, eq, sql } from 'drizzle-orm';

import { db, type Tx } from '@/lib/db';
import { introductionEmailState } from '@/lib/runtime/email/introduction';
import {
  introductionBindingFailure,
  introductionConsents,
} from '@/lib/runtime/introductions/disclosure';
import { INTRODUCTION_DISMISSED_REASON } from '@/lib/runtime/introductions/types';
import { identityPair, lockPeople, moveIdentity } from '@/lib/runtime/people/identity';
import { X_PROVIDER } from '@/lib/runtime/x/types';
import {
  audit,
  emailMessages,
  people,
  personContacts,
  personEmailConfirmations,
  type PersonEvidence,
  personIdentities,
  personIdentityChanges,
  personLinkRejections,
  sourceEvents,
} from '@/lib/schema';
import { lockIntroductionForChange } from '@/lib/server/introduction-mutations';

type Identity = typeof personIdentities.$inferSelect;
type IdentityInput = { id: string; sourceId: string; revision: number };

export async function confirmInternalEmail(
  actor: string,
  input: { personId?: string; name?: string; address: string },
) {
  return db().transaction(async (tx) => {
    await lockPeople(tx);
    const [existing] = await tx
      .select()
      .from(personIdentities)
      .where(
        and(eq(personIdentities.channel, 'email'), eq(personIdentities.identityKey, input.address)),
      );
    if (existing && existing.personId !== input.personId) {
      return {
        error:
          'This address belongs to an existing record. Search People for the address and confirm it there.',
      };
    }
    let personId = input.personId;
    let identityId = existing?.id;
    if (personId) {
      const [person] = await tx.select().from(people).where(eq(people.id, personId));
      if (!person) return { error: 'Person not found.' };
      if (!person.internalName && !input.name) return { error: 'Enter a display name.' };
      if (!person.internalName) {
        await tx.update(people).set({ internalName: input.name }).where(eq(people.id, personId));
      }
      if (!identityId) {
        const [home] = await tx.insert(people).values({}).returning({ id: people.id });
        const [identity] = await tx
          .insert(personIdentities)
          .values({
            personId,
            homePersonId: home.id,
            channel: 'email',
            identityKey: input.address,
          })
          .returning({ id: personIdentities.id });
        identityId = identity.id;
      }
    } else {
      if (!input.name) return { error: 'Enter a display name.' };
      const [person] = await tx
        .insert(people)
        .values({ internalName: input.name })
        .returning({ id: people.id });
      personId = person.id;
      const [identity] = await tx
        .insert(personIdentities)
        .values({
          personId,
          homePersonId: personId,
          channel: 'email',
          identityKey: input.address,
        })
        .returning({ id: personIdentities.id });
      identityId = identity.id;
    }

    const values = {
      personId,
      address: input.address,
      identityRevision: existing?.revision ?? 0,
      confirmedBy: actor,
    };
    const [confirmation] = await tx
      .insert(personEmailConfirmations)
      .values({ ...values, identityId })
      .onConflictDoUpdate({
        target: personEmailConfirmations.identityId,
        set: { ...values, id: crypto.randomUUID(), confirmedAt: new Date() },
        setWhere: sql`(${personEmailConfirmations.personId}, ${personEmailConfirmations.identityRevision}, ${personEmailConfirmations.address}) IS DISTINCT FROM (${personId}::uuid, ${values.identityRevision}::integer, ${input.address}::text)`,
      })
      .returning();
    if (confirmation) {
      await tx
        .insert(audit)
        .values({ actor, action: `Confirmed email identity ${identityId} for person ${personId}` });
    }
    return {
      message: input.name && !input.personId ? 'Person added.' : 'Address confirmed.',
      personId,
    };
  });
}

export async function revokeInternalEmail(actor: string, personId: string, identityId: string) {
  return db().transaction(async (tx) => {
    await lockPeople(tx);
    const [removed] = await tx
      .delete(personEmailConfirmations)
      .where(
        and(
          eq(personEmailConfirmations.personId, personId),
          eq(personEmailConfirmations.identityId, identityId),
        ),
      )
      .returning();
    if (!removed) return { error: 'Email confirmation not found.' };
    await tx
      .insert(audit)
      .values({ actor, action: `Revoked email confirmation ${removed.id} for person ${personId}` });
    return { message: 'Email confirmation revoked.' };
  });
}

async function loadIdentity(tx: Tx, input: IdentityInput) {
  const [identity] = await tx
    .select()
    .from(personIdentities)
    .where(and(eq(personIdentities.id, input.id), eq(personIdentities.revision, input.revision)));
  if (!identity) return null;
  const source = identity.channel === 'email' ? emailMessages : sourceEvents;
  const [evidence] = await tx
    .select({ id: source.id })
    .from(source)
    .where(
      and(
        eq(source.id, input.sourceId),
        eq(source.personIdentityId, identity.id),
        identity.channel === 'email' ? undefined : eq(sourceEvents.provider, identity.channel),
      ),
    );
  return evidence
    ? { identity, evidence: { channel: identity.channel, sourceId: evidence.id } }
    : null;
}

async function rejectFormerLinks(
  tx: Tx,
  identity: Identity,
  actor: string,
  reason: string,
  evidence: PersonEvidence,
) {
  const peers = await tx
    .select()
    .from(personIdentities)
    .where(eq(personIdentities.personId, identity.personId))
    .then((rows) => rows.filter(({ id }) => id !== identity.id));
  if (peers.length) {
    await tx
      .insert(personLinkRejections)
      .values(peers.map(({ id }) => identityPair(identity.id, id)))
      .onConflictDoNothing();
  }
  await Promise.all(
    peers
      .filter((peer) => peer.linkState === 'inferred' && peer.linkedViaId === identity.id)
      .map((peer) =>
        moveIdentity(tx, peer, null, { action: 'rollback', actor, reason, evidence: [evidence] }),
      ),
  );
}

async function linkPeopleIdentities(
  tx: Tx,
  actor: string,
  input: { identity: IdentityInput; target: IdentityInput; reason: string },
) {
  const from = await loadIdentity(tx, input.identity);
  const to = await loadIdentity(tx, input.target);
  if (!from || !to) return { error: 'An identity or its evidence changed. Reload and try again.' };
  if (from.identity.id === to.identity.id) return { error: 'Choose two different identities.' };
  const sameRecord = from.identity.personId === to.identity.personId;
  if (
    sameRecord &&
    (from.identity.linkState !== 'inferred' || from.identity.linkedViaId !== to.identity.id)
  ) {
    return { error: 'These identities are already on the same person.' };
  }
  if (!sameRecord) await rejectFormerLinks(tx, from.identity, actor, input.reason, from.evidence);
  const pair = identityPair(from.identity.id, to.identity.id);
  await tx
    .delete(personLinkRejections)
    .where(
      and(
        eq(personLinkRejections.firstIdentityId, pair.firstIdentityId),
        eq(personLinkRejections.secondIdentityId, pair.secondIdentityId),
      ),
    );
  await moveIdentity(
    tx,
    from.identity,
    { personId: to.identity.personId, via: to.identity.id },
    {
      action: 'confirm',
      actor,
      reason: input.reason,
      evidence: [from.evidence, to.evidence],
    },
  );
  return { message: 'Identity linked.' };
}

export async function savePersonLink(
  actor: string,
  input: { identity: IdentityInput; target: IdentityInput; reason: string },
) {
  return db().transaction(async (tx) => {
    await lockPeople(tx);
    return linkPeopleIdentities(tx, actor, input);
  });
}

export async function linkIntroductionFounderEmail(
  actor: string,
  input: { introductionId: string; personId: string; address: string; reason: string },
) {
  return db().transaction(async (tx) => {
    const locked = await lockIntroductionForChange(tx, input.introductionId);
    if (!locked) return { error: 'Introduction not found.' };
    const { proposal } = locked;
    if (proposal.dismissedAt) return { error: INTRODUCTION_DISMISSED_REASON };
    await lockPeople(tx);
    const founder = proposal.firstDisclosure;
    if (
      proposal.firstPersonId !== input.personId ||
      founder.sourceKind !== 'event' ||
      proposal.secondDisclosure.sourceKind !== 'assignment'
    ) {
      return { error: 'This introduction has no founder email to link.' };
    }
    const bindingFailure = await introductionBindingFailure(tx, proposal);
    if (bindingFailure) return { error: bindingFailure };
    const [[post], state, decisions] = await Promise.all([
      tx
        .select({ id: sourceEvents.id })
        .from(sourceEvents)
        .where(
          and(
            eq(sourceEvents.id, founder.sourceId),
            eq(sourceEvents.agentId, proposal.agentId),
            eq(sourceEvents.provider, X_PROVIDER),
          ),
        ),
      introductionEmailState(tx, proposal),
      introductionConsents(tx, proposal),
    ]);
    if (!post || !state.needsParticipantEmail || decisions.length) {
      return {
        error:
          'This introduction is no longer awaiting a founder email. Reopen the proposal to see its current state.',
      };
    }
    const [source] = await tx
      .select({
        id: personIdentities.id,
        personId: personIdentities.personId,
        revision: personIdentities.revision,
        sourceId: emailMessages.id,
      })
      .from(personIdentities)
      .innerJoin(emailMessages, eq(emailMessages.personIdentityId, personIdentities.id))
      .where(
        and(
          eq(personIdentities.channel, 'email'),
          eq(personIdentities.identityKey, input.address),
          eq(emailMessages.agentId, proposal.agentId),
          eq(personIdentities.identityKey, sql`person_email_key(${emailMessages.sender})`),
        ),
      )
      .orderBy(desc(emailMessages.receivedAt), desc(emailMessages.id))
      .limit(1);
    if (!source) {
      return {
        error: 'This address needs a matching inbound email received by the proposing agent.',
      };
    }
    if (source.personId === proposal.secondPersonId) {
      return { error: 'Choose an address belonging to the founder.' };
    }
    return linkPeopleIdentities(tx, actor, {
      identity: source,
      target: { id: founder.identityId, revision: founder.identityRevision, sourceId: post.id },
      reason: input.reason,
    });
  });
}

export async function removePersonLink(
  actor: string,
  input: { identity: IdentityInput; reason: string },
) {
  return await db().transaction(async (tx) => {
    await lockPeople(tx);
    const from = await loadIdentity(tx, input.identity);
    if (!from || from.identity.linkState === 'standalone') {
      return { error: 'The link changed. Reload and try again.' };
    }
    await rejectFormerLinks(tx, from.identity, actor, input.reason, from.evidence);
    const [previous] = await tx
      .select({ evidence: personIdentityChanges.evidence })
      .from(personIdentityChanges)
      .where(
        and(
          eq(personIdentityChanges.identityId, from.identity.id),
          eq(personIdentityChanges.toPersonId, from.identity.personId),
        ),
      )
      .orderBy(desc(personIdentityChanges.createdAt), desc(personIdentityChanges.id))
      .limit(1);
    await moveIdentity(tx, from.identity, null, {
      action: 'unlink',
      actor,
      reason: input.reason,
      evidence: previous?.evidence ?? [from.evidence],
    });
    return { message: 'Identity unlinked.' };
  });
}

export async function savePersonContact(
  actor: string,
  input: {
    personId: string;
    kind: 'phone' | 'instagram';
    label: string;
    providerAccountId: string | null;
  },
) {
  return await db().transaction(async (tx) => {
    await lockPeople(tx);
    const [person] = await tx
      .select({ id: people.id })
      .from(people)
      .where(eq(people.id, input.personId));
    if (!person) return { error: 'Person not found.' };
    const [contact] = await tx
      .insert(personContacts)
      .values(input)
      .onConflictDoNothing()
      .returning({ id: personContacts.id });
    if (!contact) return { error: 'This contact method was already recorded.' };
    await tx.insert(audit).values({ actor, action: 'people.contact.add' });
    return { message: 'Contact added.' };
  });
}

export async function removePersonContact(actor: string, personId: string, contactId: string) {
  return await db().transaction(async (tx) => {
    await lockPeople(tx);
    const [contact] = await tx
      .delete(personContacts)
      .where(and(eq(personContacts.id, contactId), eq(personContacts.personId, personId)))
      .returning({ id: personContacts.id });
    if (!contact) return { error: 'Contact not found.' };
    await tx.insert(audit).values({ actor, action: 'people.contact.remove' });
    return { message: 'Contact removed.' };
  });
}
