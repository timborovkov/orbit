import { randomUUID } from 'node:crypto';

import { and, eq, isNull, or, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { inOrder } from '@/lib/in-order';
import {
  enqueueMemoryEmbedding,
  identityKey,
  personFields,
  verifiedMemoryCandidates,
} from '@/lib/runtime/memory/store';
import { type MemoryCandidate, memoryFact } from '@/lib/runtime/memory/types';
import type { Session } from '@/lib/runtime/sessions/types';
import { agentMemories, emailMessages, messageEvidence, sourceEvents } from '@/lib/schema';

/** `corrected_by` holds this when the agent changed its own memory. Any other value is a person. */
const AGENT_CORRECTION = 'agent';

const changeableByAgent = or(
  isNull(agentMemories.correctedBy),
  eq(agentMemories.correctedBy, AGENT_CORRECTION),
);

/** A message or post the agent received, held so that its text cannot change before the commit. */
async function lockSource(tx: Tx, agentId: string, id: string) {
  await inOrder([emailMessages, sourceEvents], (table) =>
    tx
      .select({ id: table.id })
      .from(table)
      .where(and(eq(table.id, id), eq(table.agentId, agentId)))
      .for('share'),
  );
  const [evidence] = await tx
    .select()
    .from(messageEvidence)
    .where(and(eq(messageEvidence.agentId, agentId), eq(messageEvidence.sourceId, id)));
  if (!evidence) return null;
  // The same bound that extraction uses, so a quote is always near the start of a message.
  const body = evidence.body.slice(0, 8_000);
  return { ...evidence, body, text: evidence.title ? [evidence.title, body] : [body] };
}

/**
 * Save what the agent wants to keep. With a source, the quote must be in it word for word. Without
 * one the memory rests on the agent's own work, and it cannot be a fact about a person.
 */
export async function saveMemory(
  tx: Tx,
  session: Session,
  candidate: MemoryCandidate,
  sourceId?: string,
): Promise<{ saved: true; id: string } | { error: string }> {
  const { agentId } = session;
  const evidence = sourceId
    ? await lockSource(tx, agentId, sourceId)
    : {
        sourceKind: 'session',
        sourceId: session.id,
        sourceAt: new Date(),
        author: null,
        personIdentityId: null,
        body: candidate.quote,
        text: [candidate.quote],
      };
  if (!evidence) return { error: 'You have not received a message or post with this ID.' };
  const [verified] = verifiedMemoryCandidates([candidate], evidence);
  if (!verified)
    return {
      error:
        candidate.subjectKind === 'person'
          ? 'The source must be a message in which the person says this about themselves. Quote that sentence exactly.'
          : 'The quote is not in the source. Copy it word for word.',
    };
  const fields =
    verified.subjectKind === 'person'
      ? personFields(verified.personFact, evidence.author)
      : {
          subject: verified.subject,
          topic: verified.topic,
          fact: verified.subjectKind === 'note' ? verified.note.text : verified.fact,
          note: verified.subjectKind === 'note' ? verified.note : null,
        };
  const values = {
    ...fields,
    quote: verified.quote,
    runId: null,
    sessionId: session.id,
    sourceKind: evidence.sourceKind,
    sourceId: evidence.sourceId,
    sourceAt: evidence.sourceAt,
    learnedAt: new Date(),
    expiresOn: verified.expiresOn ?? null,
    reviewOn: verified.reviewOn ?? null,
    correctedBy: null,
    correctedAt: null,
    revision: randomUUID(),
    embedding: null,
    embeddingModel: null,
  };
  const key = identityKey(verified, evidence);
  const [entry] = await tx
    .insert(agentMemories)
    .values({ ...values, agentId, subjectKind: verified.subjectKind, identityKey: key })
    .onConflictDoUpdate({
      target: [agentMemories.agentId, agentMemories.subjectKind, agentMemories.identityKey],
      set: values,
      setWhere: and(changeableByAgent, sql`${agentMemories.sourceAt} <= excluded.source_at`),
    })
    .returning();
  if (!entry) {
    const [existing] = await tx
      .select()
      .from(agentMemories)
      .where(
        and(
          eq(agentMemories.agentId, agentId),
          eq(agentMemories.subjectKind, verified.subjectKind),
          eq(agentMemories.identityKey, key),
        ),
      );
    return {
      error:
        existing?.correctedBy && existing.correctedBy !== AGENT_CORRECTION
          ? `An administrator set memory ${existing.id} on this subject and topic. It stays as it is.`
          : `A newer source already set memory ${existing?.id} on this subject and topic.`,
    };
  }
  if (entry.subjectKind !== 'person') await enqueueMemoryEmbedding(tx, reference(entry));
  return { saved: true, id: entry.id };
}

const reference = ({ id, agentId, revision }: typeof agentMemories.$inferSelect) => ({
  id,
  agentId,
  revision,
});

/** The agent's own memory, if it may change it. */
async function lockOwn(tx: Tx, agentId: string, id: string) {
  const [entry] = await tx
    .select()
    .from(agentMemories)
    .where(and(eq(agentMemories.id, id), eq(agentMemories.agentId, agentId)))
    .for('update');
  if (!entry) return { error: 'There is no memory with this ID.' };
  if (entry.subjectKind === 'outcome')
    return { error: 'Orbit records deliveries itself. You cannot change them.' };
  if (entry.correctedBy && entry.correctedBy !== AGENT_CORRECTION)
    return { error: 'An administrator set this memory. You cannot change it.' };
  return { entry };
}

/** Reword or redate a memory. It keeps its original source, which now shows where it began. */
export async function correctMemory(
  tx: Tx,
  agentId: string,
  id: string,
  change: { fact?: string; expiresOn?: string | null; reviewOn?: string | null },
) {
  const { entry, error } = await lockOwn(tx, agentId, id);
  if (!entry) return { error };
  if (entry.subjectKind === 'person' && change.fact !== undefined)
    return {
      error: 'Facts about a person come from their own words. Save the new one with its source.',
    };
  const fact = change.fact === undefined ? entry.fact : memoryFact.parse(change.fact);
  const reworded = fact !== entry.fact;
  const [updated] = await tx
    .update(agentMemories)
    .set({
      fact,
      note: entry.note && { ...entry.note, text: fact },
      expiresOn: change.expiresOn,
      reviewOn: change.reviewOn,
      ...(reworded && {
        correctedBy: AGENT_CORRECTION,
        correctedAt: new Date(),
        revision: randomUUID(),
        embedding: null,
        embeddingModel: null,
      }),
    })
    .where(eq(agentMemories.id, entry.id))
    .returning();
  if (reworded) await enqueueMemoryEmbedding(tx, reference(updated));
  return { corrected: true };
}

export async function forgetMemory(tx: Tx, agentId: string, id: string) {
  const { entry, error } = await lockOwn(tx, agentId, id);
  if (!entry) return { error };
  await tx.delete(agentMemories).where(eq(agentMemories.id, entry.id));
  return { forgotten: true };
}
