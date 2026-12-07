import { and, desc, eq, exists, ilike, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';

import { type Db, db, type Tx } from '@/lib/db';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import { publicationRates } from '@/lib/runtime/routines/metrics';
import {
  actionIntents,
  followUps,
  outboundActions,
  publicationMetrics,
  runs,
  sourceEvents,
} from '@/lib/schema';

export async function publishingHistory(
  agentId: string,
  options: {
    query?: string;
    before?: Date;
    limit: number;
    sentOnly?: boolean;
    excludeRun?: string;
  },
  store: Db | Tx = db(),
) {
  const routines = channelRoutines();
  const publicationTypes = routines.flatMap(({ publication }) =>
    publication ? [publication.actionType] : [],
  );
  const actionTypes = options.sentOnly
    ? publicationTypes
    : routines.flatMap(({ action }) => (action ? [action] : []));
  if (!actionTypes.length) return { actions: [], skipped: [], comments: [] };
  const query = options.query ? '%' + options.query.replace(/[\\%_]/g, '\\$&') + '%' : undefined;
  const rows = await store
    .select({
      id: actionIntents.id,
      runId: actionIntents.runId,
      action: actionIntents.actionType,
      createdAt: actionIntents.createdAt,
      review: actionIntents.reviewStatus,
      reviewedAt: actionIntents.reviewedAt,
      reviewNote: actionIntents.reviewNote,
      decision: actionIntents.decision,
      reasons: actionIntents.reasons,
      draft: actionIntents.payload,
      result: runs.result,
      sentAt: outboundActions.completedAt,
      threadPostIds: outboundActions.threadPostIds,
      status: outboundActions.status,
      body: outboundActions.body,
      outboundId: outboundActions.id,
    })
    .from(actionIntents)
    .leftJoin(
      outboundActions,
      and(eq(outboundActions.agentId, agentId), eq(outboundActions.intentId, actionIntents.id)),
    )
    .leftJoin(runs, and(eq(runs.agentId, agentId), eq(runs.id, actionIntents.runId)))
    .where(
      and(
        eq(actionIntents.agentId, agentId),
        inArray(actionIntents.actionType, actionTypes),
        options.before ? lt(actionIntents.createdAt, options.before) : undefined,
        options.excludeRun
          ? or(ne(actionIntents.runId, options.excludeRun), isNull(actionIntents.runId))
          : undefined,
        options.sentOnly
          ? or(
              eq(outboundActions.status, 'sent'),
              sql`cardinality(${outboundActions.threadPostIds})>0`,
            )
          : undefined,
        query
          ? or(
              ilike(outboundActions.body, query),
              ilike(actionIntents.reviewNote, query),
              sql`(${actionIntents.payload}->>'draft') ILIKE ${query}`,
              sql`(${actionIntents.payload}->>'originalDraft') ILIKE ${query}`,
            )
          : undefined,
      ),
    )
    .orderBy(desc(actionIntents.createdAt), desc(actionIntents.id))
    .limit(options.limit);
  const ids = rows.flatMap(({ outboundId }) => (outboundId ? [outboundId] : []));
  const measurements = ids.length
    ? await store
        .select()
        .from(publicationMetrics)
        .where(inArray(publicationMetrics.outboundId, ids))
        .orderBy(publicationMetrics.hoursAfterPost)
    : [];
  const skipReason = sql<string | null>`${runs.result}->'steps'-> -1->'decision'->>'reason'`;
  const [skipped, comments] = options.sentOnly
    ? [[], []]
    : await Promise.all([
        store
          .select({
            id: runs.id,
            createdAt: runs.createdAt,
            reason: skipReason,
          })
          .from(runs)
          .where(
            and(
              eq(runs.agentId, agentId),
              eq(runs.toolFlow, 'publication'),
              eq(runs.status, 'completed'),
              sql`${runs.result}->'actions' = '[]'::jsonb`,
              options.before ? lt(runs.createdAt, options.before) : undefined,
              options.excludeRun ? ne(runs.id, options.excludeRun) : undefined,
              query ? or(ilike(skipReason, query), ilike(runs.input, query)) : undefined,
            ),
          )
          .orderBy(desc(runs.createdAt), desc(runs.id))
          .limit(options.limit),
        store
          .select({
            id: sourceEvents.id,
            channel: sourceEvents.provider,
            postId: sourceEvents.threadId,
            receivedAt: sourceEvents.ingestedAt,
            text: sourceEvents.text,
          })
          .from(sourceEvents)
          .where(
            and(
              eq(sourceEvents.agentId, agentId),
              options.before ? lt(sourceEvents.ingestedAt, options.before) : undefined,
              query ? ilike(sourceEvents.text, query) : undefined,
              exists(
                store
                  .select({ id: outboundActions.id })
                  .from(outboundActions)
                  .innerJoin(actionIntents, eq(outboundActions.intentId, actionIntents.id))
                  .where(
                    and(
                      eq(outboundActions.agentId, agentId),
                      eq(actionIntents.agentId, agentId),
                      eq(outboundActions.status, 'sent'),
                      inArray(outboundActions.actionType, publicationTypes),
                      eq(outboundActions.providerMessageId, sourceEvents.threadId),
                      ne(sourceEvents.providerEventId, sourceEvents.threadId),
                      sql`split_part(${outboundActions.actionType}, '.', 1) = ${sourceEvents.provider}`,
                      sql`(${actionIntents.payload}->>'accountId') IS NOT DISTINCT FROM ${sourceEvents.accountId}`,
                    ),
                  ),
              ),
            ),
          )
          .orderBy(desc(sourceEvents.ingestedAt), desc(sourceEvents.id))
          .limit(options.limit),
      ]);
  return {
    actions: rows.map(({ outboundId, body, draft, result, ...row }) => {
      const original =
        typeof draft.originalDraft === 'string'
          ? draft.originalDraft
          : result?.actions.find(({ type }) => type === row.action)?.draft;
      const final = body ?? (typeof draft.draft === 'string' ? draft.draft : null);
      return {
        ...row,
        text: final?.slice(0, 1000) ?? null,
        originalDraft: original && original !== final ? original.slice(0, 1000) : null,
        metrics: measurements
          .filter((metric) => metric.outboundId === outboundId)
          .map(({ outboundId: _, ...counts }) => ({
            ...counts,
            postAgeHours: row.sentAt
              ? (counts.observedAt.getTime() - row.sentAt.getTime()) / 3600_000
              : null,
            ...publicationRates(counts),
          })),
      };
    }),
    skipped: skipped.map(({ reason, ...row }) => ({
      ...row,
      reason: reason?.slice(0, 500) ?? null,
    })),
    comments: comments.map(({ text, ...row }) => ({ ...row, text: text.slice(0, 1000) })),
  };
}

export async function publishingBriefing(agentId: string, runId: string) {
  const [history, open] = await Promise.all([
    publishingHistory(agentId, { limit: 5, excludeRun: runId }),
    db()
      .select({ channel: followUps.channel, subject: followUps.subject, dueAt: followUps.dueAt })
      .from(followUps)
      .where(
        and(eq(followUps.agentId, agentId), inArray(followUps.status, ['scheduled', 'running'])),
      )
      .orderBy(followUps.dueAt)
      .limit(5),
  ]);
  return { ...history, open };
}
