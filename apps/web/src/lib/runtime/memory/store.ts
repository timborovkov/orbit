import { and, eq, isNull } from 'drizzle-orm';

import { db, type Tx } from '@/lib/db';
import { enqueueJob } from '@/lib/queue/jobs';
import {
  knowledgeEmbeddingDimensions,
  knowledgeEmbeddingModelId,
  validateKnowledgeVector,
} from '@/lib/runtime/knowledge/embed';
import { resolveKnowledgeEmbedders } from '@/lib/runtime/knowledge/provider';
import { supportsPersonFact } from '@/lib/runtime/memory/person-source';
import {
  MEMORY_EMBED_JOB,
  type MemoryCandidate,
  memoryCandidate,
  type MemoryRef,
  personMemoryLabels,
  personMemoryStatement,
  personMemorySubject,
} from '@/lib/runtime/memory/types';
import { agentMemories } from '@/lib/schema';

type EntryKey = MemoryRef & { agentId: string };

function topicKey(candidate: { subject: string; topic: string }) {
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
  return JSON.stringify([normalize(candidate.subject), normalize(candidate.topic)]);
}

type CaptureEvidence = {
  body: string;
  /** Every text a quote may come from, such as a subject and the body. */
  text: string[];
  author: string | null;
  personIdentityId: string | null;
};

export function identityKey(candidate: MemoryCandidate, evidence: CaptureEvidence) {
  return candidate.subjectKind === 'person'
    ? JSON.stringify([evidence.personIdentityId, candidate.personFact.field])
    : `[${JSON.stringify(evidence.personIdentityId)},${topicKey(candidate)}]`;
}

export function verifiedMemoryCandidates(
  candidates: unknown[] | undefined,
  evidence: CaptureEvidence,
) {
  const seen = new Set<string>();
  return (candidates ?? []).slice(0, 3).flatMap((raw) => {
    const parsed = memoryCandidate.safeParse(raw);
    if (!parsed.success) return [];
    const candidate = parsed.data;
    if (candidate.subjectKind === 'note' && !candidate.subject) {
      candidate.subject = evidence.author ? personMemorySubject(evidence.author) : 'Interaction';
    }
    if (candidate.subjectKind === 'person') {
      if (
        !evidence.personIdentityId ||
        !supportsPersonFact(
          evidence.body,
          candidate.quote,
          candidate.personFact.field,
          candidate.personFact.value,
        )
      )
        return [];
    } else if (!evidence.text.some((text) => text.includes(candidate.quote))) return [];
    const key = JSON.stringify([candidate.subjectKind, identityKey(candidate, evidence)]);
    if (seen.has(key)) return [];
    seen.add(key);
    return [candidate];
  });
}

export async function enqueueMemoryEmbedding(tx: Tx, entry: EntryKey) {
  await enqueueJob(tx, {
    type: MEMORY_EMBED_JOB,
    payload: entry,
    idempotencyKey: `${MEMORY_EMBED_JOB}:${entry.id}:${entry.revision}`,
    maxAttempts: 3,
  });
}

export function personFields(
  { field, value }: Extract<MemoryCandidate, { subjectKind: 'person' }>['personFact'],
  author: string | null,
) {
  const subject = personMemorySubject(author);
  return {
    subject,
    topic: personMemoryLabels[field],
    fact: personMemoryStatement(subject, field, value),
    personField: field,
    personValue: value,
  };
}

export async function processMemoryEmbedding(
  payload: Record<string, unknown>,
  signal?: AbortSignal,
) {
  const { id, agentId, revision } = payload;
  if (typeof id !== 'string' || typeof agentId !== 'string' || typeof revision !== 'string') return;
  const scope = and(
    eq(agentMemories.id, id),
    eq(agentMemories.agentId, agentId),
    eq(agentMemories.revision, revision),
    isNull(agentMemories.embedding),
  );
  const [entry] = await db()
    .select({
      subject: agentMemories.subject,
      topic: agentMemories.topic,
      fact: agentMemories.fact,
    })
    .from(agentMemories)
    .where(scope);
  if (!entry) return;
  signal?.throwIfAborted();
  const provider = await resolveKnowledgeEmbedders(agentId);
  const embedding = validateKnowledgeVector(
    await provider.embedOne(`${entry.subject} ${entry.topic}: ${entry.fact}`, signal),
    knowledgeEmbeddingDimensions(),
  );
  signal?.throwIfAborted();
  await db()
    .update(agentMemories)
    .set({ embedding, embeddingModel: knowledgeEmbeddingModelId() })
    .where(scope);
}
