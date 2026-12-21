import { and, eq, inArray, sql } from 'drizzle-orm';

import { type Db, db, type Tx } from '@/lib/db';
import type { ModelStage } from '@/lib/runtime/model-profiles';
import type { ReplyFeedbackKind } from '@/lib/runtime/x/manual-reply-input';
import { sourceEvents, xReplyReviewOutcomes, xReplyReviews } from '@/lib/schema';

export type ReplyFeedbackRef = { id: string; kind: ReplyFeedbackKind; cited: boolean };
export type ReplyFeedbackExample = {
  id: string;
  kind: ReplyFeedbackKind;
  source: string;
  original?: string;
  final?: string;
  note?: string;
};
export type ReplyFeedbackSnapshot = Record<ModelStage, string[]>;

const kind = sql<ReplyFeedbackKind>`case
  when ${xReplyReviewOutcomes.status} = 'posted'
    then case when regexp_replace(${xReplyReviews.originalDraft}, '^[[:space:]]+|[[:space:]]+$', '', 'g')
      = ${xReplyReviewOutcomes.finalText}
      then 'posted' else 'edited' end
  else ${xReplyReviewOutcomes.category} end`;

function feedbackRows(store: Db | Tx, agentId: string) {
  return store
    .select({
      id: xReplyReviews.id,
      postId: xReplyReviews.postId,
      kind: kind.as('kind'),
      original: xReplyReviews.originalDraft,
      final: xReplyReviewOutcomes.finalText,
      note: xReplyReviewOutcomes.note,
      source: sourceEvents.text,
      reviewedAt: xReplyReviewOutcomes.createdAt,
    })
    .from(xReplyReviews)
    .innerJoin(
      xReplyReviewOutcomes,
      and(
        eq(xReplyReviewOutcomes.reviewId, xReplyReviews.id),
        eq(xReplyReviewOutcomes.agentId, xReplyReviews.agentId),
      ),
    )
    .innerJoin(
      sourceEvents,
      and(
        eq(sourceEvents.id, xReplyReviews.sourceEventId),
        eq(sourceEvents.agentId, xReplyReviews.agentId),
      ),
    )
    .where(and(eq(xReplyReviews.agentId, agentId), sql`${kind} is not null`))
    .as('own_review_feedback');
}

export async function loadReplyFeedback(
  agentId: string,
  stage: ModelStage,
  query: string,
  snapshot?: string[],
  store: Db | Tx = db(),
): Promise<ReplyFeedbackExample[]> {
  if (snapshot?.length === 0) return [];
  const eligible = feedbackRows(store, agentId);
  const terms = sql`(
    select to_tsquery('english', string_agg(quote_literal(word), ' | '))
    from unnest(tsvector_to_array(to_tsvector('english', ${query.slice(0, 2000)}))) word
  )`;
  const rank = sql`ts_rank_cd(to_tsvector('english', ${eligible.source}), ${terms})`;
  const rows = await store
    .select()
    .from(eligible)
    .where(
      and(
        inArray(
          eligible.kind,
          stage === 'evaluator'
            ? ['posted', 'edited', 'conversation']
            : ['posted', 'edited', 'wording'],
        ),
        snapshot ? inArray(eligible.id, snapshot) : undefined,
        !snapshot && stage === 'evaluator' ? sql`${rank} > 0` : undefined,
      ),
    )
    .orderBy(
      snapshot
        ? sql`array_position(array[${sql.join(
            snapshot.map((id) => sql`${id}::uuid`),
            sql`, `,
          )}], ${eligible.id})`
        : sql`${rank} desc nulls last`,
      sql`${eligible.reviewedAt} desc`,
      sql`${eligible.id} desc`,
    )
    .limit(3);
  return rows.map(({ id, kind: exampleKind, source, original, final, note }) => ({
    id,
    kind: exampleKind,
    source: source.slice(0, 500),
    ...(stage === 'main' && { original: original.slice(0, 500), final: final?.slice(0, 500) }),
    ...(note && { note: note.slice(0, 250) }),
  }));
}

export async function snapshotReplyFeedback(tx: Tx, agentId: string, query: string) {
  const [evaluator, main] = await Promise.all([
    loadReplyFeedback(agentId, 'evaluator', query, undefined, tx),
    loadReplyFeedback(agentId, 'main', query, undefined, tx),
  ]);
  return { evaluator: evaluator.map(({ id }) => id), main: main.map(({ id }) => id) };
}

export async function repeatedReplyFeedback(store: Db | Tx, agentId: string) {
  const eligible = feedbackRows(store, agentId);
  const rows = await store
    .select({
      kind: eligible.kind,
      count: sql<number>`count(distinct ${eligible.postId})::int`,
      shortened: sql<number>`count(distinct ${eligible.postId}) filter (
      where length(${eligible.final}) <= length(${eligible.original}) * 0.8
    )::int`,
    })
    .from(eligible)
    .groupBy(eligible.kind)
    .having(sql`count(distinct ${eligible.postId}) >= 3`);
  return rows;
}
