import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { parsePublication, X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { xPostId } from '@/lib/runtime/x/reply-input';
import { actionIntents, outboundActions } from '@/lib/schema';

function confirmedPublications(tx: Tx, agentId: string, accountId: string) {
  return tx
    .select({
      publishedAt:
        sql<Date>`coalesce(${outboundActions.threadStartedAt},${outboundActions.completedAt})`.as(
          'published_at',
        ),
      id: outboundActions.providerMessageId,
      body: outboundActions.body,
      segments: outboundActions.threadPostIds,
      rich: sql<boolean>`coalesce(${actionIntents.payload}->>'richDraft','false')='true'`.as(
        'rich',
      ),
    })
    .from(outboundActions)
    .innerJoin(actionIntents, eq(actionIntents.id, outboundActions.intentId))
    .where(
      and(
        eq(outboundActions.agentId, agentId),
        eq(outboundActions.actionType, X_POST_ACTION),
        // A native repost returns the source author's ID. It is never an owned reply target.
        sql`NOT (coalesce(${actionIntents.payload}->>'richDraft','false')='true' AND ${outboundActions.body} ~ ${'^[[:space:]]*Repost:\n'})`,
        sql`${actionIntents.payload}->>'accountId'=${accountId}`,
        or(
          eq(outboundActions.status, 'sent'),
          sql`cardinality(${outboundActions.threadPostIds})>0`,
        ),
      ),
    )
    .as('published');
}
function publishedParts(row: {
  id: string | null;
  body: string;
  segments: string[];
  rich: boolean;
}) {
  const draft = parsePublication(row.body, row.rich);
  if (!draft || draft.format === 'repost') return [];
  if (draft.format === 'thread')
    return row.segments.flatMap((id, index) =>
      draft.segments[index] ? [{ id, text: draft.segments[index], root: index === 0 }] : [],
    );
  return row.id && xPostId.safeParse(row.id).success
    ? [{ id: row.id, text: draft.text, root: true }]
    : [];
}
export async function loadConfirmedXParents(
  tx: Tx,
  agentId: string,
  accountId: string,
  ids: string[],
) {
  if (!ids.length) return [];
  const p = confirmedPublications(tx, agentId, accountId);
  const requested = new Set(ids);
  const rows = await tx
    .select()
    .from(p)
    .where(
      or(
        inArray(p.id, ids),
        sql`${p.segments} && ARRAY[${sql.join(
          ids.map((id) => sql`${id}`),
          sql`,`,
        )}]::text[]`,
      ),
    );
  return rows.flatMap(publishedParts).filter((post) => requested.has(post.id));
}
export async function recentXPublications(tx: Tx, agentId: string, accountId: string, since: Date) {
  const p = confirmedPublications(tx, agentId, accountId);
  const rows = await tx
    .select({ id: p.id, body: p.body, segments: p.segments, rich: p.rich })
    .from(p)
    .where(sql`${p.publishedAt}>=${since.toISOString()}`)
    .orderBy(desc(p.publishedAt))
    .limit(10);
  return rows.flatMap(publishedParts);
}
