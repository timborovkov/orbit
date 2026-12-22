import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';

import { db } from '@/lib/db';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import { publicationRates } from '@/lib/runtime/routines/metrics';
import { actionIntents, outboundActions, publicationMetrics, runs } from '@/lib/schema';

/** What the agent published, newest first, with how each post was received. */
export async function publishingHistory(agentId: string, limit: number) {
  const actionTypes = channelRoutines().flatMap(({ publication }) =>
    publication ? [publication.actionType] : [],
  );
  if (!actionTypes.length) return [];
  const rows = await db()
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
        or(
          eq(outboundActions.status, 'sent'),
          sql`cardinality(${outboundActions.threadPostIds})>0`,
        ),
      ),
    )
    .orderBy(desc(actionIntents.createdAt), desc(actionIntents.id))
    .limit(limit);
  const ids = rows.flatMap(({ outboundId }) => (outboundId ? [outboundId] : []));
  const measurements = ids.length
    ? await db()
        .select()
        .from(publicationMetrics)
        .where(inArray(publicationMetrics.outboundId, ids))
        .orderBy(publicationMetrics.hoursAfterPost)
    : [];
  return rows.map(({ outboundId, body, draft, result, ...row }) => {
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
  });
}
