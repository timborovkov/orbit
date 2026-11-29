import { and, desc, eq, ilike, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';

import { type Db, db, type Tx } from '@/lib/db';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import { publicationRates } from '@/lib/runtime/routines/metrics';
import { actionIntents, followUps, outboundActions, publicationMetrics, runs } from '@/lib/schema';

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
  const actionTypes = channelRoutines().flatMap(({ trigger, action }) =>
    action && (trigger === 'schedule' || !options.sentOnly) ? [action] : [],
  );
  if (!actionTypes.length) return { actions: [], skipped: [] };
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
        options.sentOnly ? eq(outboundActions.status, 'sent') : undefined,
        query
          ? or(
              ilike(outboundActions.body, query),
              ilike(actionIntents.reviewNote, query),
              sql`(${actionIntents.payload}->>'draft') ILIKE ${query}`,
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
  const skipped =
    options.sentOnly || query
      ? []
      : await store
          .select({
            id: runs.id,
            createdAt: runs.createdAt,
            result: runs.result,
          })
          .from(runs)
          .where(
            and(
              eq(runs.agentId, agentId),
              eq(runs.toolFlow, 'publication'),
              eq(runs.status, 'completed'),
              options.before ? lt(runs.createdAt, options.before) : undefined,
              options.excludeRun ? ne(runs.id, options.excludeRun) : undefined,
            ),
          )
          .orderBy(desc(runs.createdAt))
          .limit(options.limit);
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
    skipped: skipped
      .filter(({ result }) => !result.actions.length)
      .map(({ id, createdAt, result }) => ({
        id,
        createdAt,
        reason: result.steps.at(-1)?.decision.reason?.slice(0, 500) ?? null,
      })),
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
