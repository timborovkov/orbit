import { sql } from 'drizzle-orm';

import { isBudgetError } from '@/lib/budgets';
import { db } from '@/lib/db';
import { mergeHybridRanks } from '@/lib/knowledge/rank';
import {
  knowledgeEmbeddingDimensions,
  knowledgeEmbeddingModelId,
  validateKnowledgeVector,
} from '@/lib/runtime/knowledge/embed';
import { DEEP_MEMORY_LIMIT, type RecalledMemory } from '@/lib/runtime/memory/types';
import { reportFailure } from '@/lib/runtime/telemetry';

export type FoundMemory = RecalledMemory & {
  channel: string;
  personId: string | null;
  /** Set by an administrator. The agent may read it, but not change it. */
  fixed: boolean;
};

/**
 * Durable memories by meaning and words, across everyone the agent deals with. Structured facts
 * about a person come only with that person, so they are never mistaken for someone else's.
 */
export async function searchMemories(options: {
  agentId: string;
  query?: string;
  personId?: string;
  limit?: number;
  /** Without it, or when it fails, the words alone decide. */
  embedQuery?: (query: string) => Promise<number[]>;
}): Promise<FoundMemory[]> {
  const { agentId, personId, query = '', limit = DEEP_MEMORY_LIMIT } = options;
  const model = knowledgeEmbeddingModelId();
  // Evidence is joined first: a memory whose source is gone must not be found.
  const visible = sql`
    SELECT memory.id, memory.revision, memory.subject_kind AS "subjectKind", memory.subject,
      memory.topic, memory.fact, memory.note, memory.learned_at AS "learnedAt",
      CASE WHEN memory.person_field IS NOT NULL THEN
        jsonb_build_object('field', memory.person_field, 'value', memory.person_value) END AS "personFact",
      memory.corrected_by IS NOT NULL AND memory.corrected_by <> 'agent' AS fixed,
      origin.channel, origin.person_id AS "personId",
      memory.search_vector, memory.embedding, memory.embedding_model
    FROM agent_memories memory
    JOIN LATERAL (
      SELECT evidence.channel, identity.person_id FROM memory_evidence evidence
      LEFT JOIN person_identities identity ON identity.id = evidence.person_identity_id
      WHERE evidence.agent_id = memory.agent_id AND evidence.source_kind = memory.source_kind
        AND evidence.source_id = memory.source_id
      LIMIT 1
    ) origin ON true
    WHERE memory.agent_id = ${agentId}
      AND (memory.expires_on IS NULL OR memory.expires_on > (now() AT TIME ZONE 'UTC')::date)
      AND ${personId ? sql`origin.person_id = ${personId}` : sql`memory.subject_kind <> 'person'`}`;
  type Row = Omit<FoundMemory, 'learnedAt'> & { learnedAt: Date | string; score: number };
  const columns = sql`id, revision, "subjectKind", subject, topic, fact, note, "learnedAt",
    "personFact", fixed, channel, "personId"`;

  const vector =
    query && options.embedQuery ? await embed(agentId, query, options.embedQuery) : null;
  const facts = personId
    ? await db().execute<Row>(sql`
        SELECT DISTINCT ON ("personFact"->>'field') ${columns}, 1 AS score
        FROM (${visible}) found WHERE "subjectKind" = 'person'
        ORDER BY "personFact"->>'field', fixed DESC, "learnedAt" DESC, id`)
    : [];
  const other = sql`(SELECT * FROM (${visible}) found WHERE "subjectKind" <> 'person') found`;
  const [semantic, lexical] = await Promise.all([
    vector
      ? db().execute<Row>(sql`
          SELECT ${columns}, 1 - (embedding <=> ${vector}::vector) AS score FROM ${other}
          WHERE embedding IS NOT NULL AND embedding_model = ${model}
            AND embedding <=> ${vector}::vector <= 0.6
          ORDER BY embedding <=> ${vector}::vector, id LIMIT ${limit * 3}`)
      : [],
    query
      ? db().execute<Row>(sql`
          WITH terms AS (
            SELECT string_agg(quote_literal(term), ' | ')::tsquery AS value
            FROM unnest(tsvector_to_array(to_tsvector('english', ${query}))) AS term
          )
          SELECT ${columns}, ts_rank_cd(search_vector, terms.value) AS score FROM ${other}, terms
          WHERE search_vector @@ terms.value
          ORDER BY score DESC, id LIMIT ${limit * 3}`)
      : db().execute<Row>(sql`
          SELECT ${columns}, 1 AS score FROM ${other} ORDER BY "learnedAt" DESC, id LIMIT ${limit}`),
  ]);
  const ranked = mergeHybridRanks<Row>(
    semantic.map((row) => ({ ...row, vectorScore: row.score })),
    lexical.map((row) => ({ ...row, textScore: row.score })),
    { limit },
  ).map(({ source }) => source);
  return [...facts, ...(query ? ranked : lexical)].slice(0, limit).map((row) => ({
    id: row.id,
    revision: row.revision,
    subjectKind: row.subjectKind,
    subject: row.subject,
    topic: row.topic,
    fact: row.fact,
    ...(row.personFact && { personFact: row.personFact }),
    ...(row.note && { note: row.note }),
    learnedAt: new Date(row.learnedAt).toISOString(),
    channel: row.channel,
    personId: row.personId,
    fixed: row.fixed,
  }));
}

async function embed(
  agentId: string,
  query: string,
  embedQuery: (query: string) => Promise<number[]>,
) {
  const [indexed] = await db().execute(sql`
    SELECT 1 FROM agent_memories WHERE agent_id = ${agentId}
      AND embedding_model = ${knowledgeEmbeddingModelId()} LIMIT 1`);
  if (!indexed) return null;
  try {
    return JSON.stringify(
      validateKnowledgeVector(await embedQuery(query), knowledgeEmbeddingDimensions()),
    );
  } catch (error) {
    // Paused, stopped or taken over. Anything else leaves the search by words.
    if (isBudgetError(error)) {
      if (error.kind === 'cancelled') throw error;
    } else reportFailure('worker.runtime', { agentId }, error);
    return null;
  }
}
