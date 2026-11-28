import { and, eq, gte, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { actionIntents, outboundActions } from '@/lib/schema';

export async function loadRecentlyEngagedAuthorIds(
  tx: Tx,
  agentId: string,
  authorIds: string[],
  withinHours: number,
  now = new Date(),
  excludeRunId?: string,
  reviewingIntentId?: string,
): Promise<Set<string>> {
  const wanted = new Set(authorIds.filter(Boolean));
  if (!wanted.size) return new Set();

  const since = new Date(now.getTime() - Math.max(1, withinHours) * 60 * 60 * 1000);
  const wantedRecipients = [...wanted].map((authorId) => sql`${`x:${authorId}`}`);
  // Waiting replies reserve the author in creation order. Once a send starts it takes
  // precedence over every reservation, including an older proposal under review.
  const hasPriority = reviewingIntentId
    ? sql`(${actionIntents.createdAt}, ${actionIntents.id}) < (
        select created_at, id from action_intents where id = ${reviewingIntentId}
      )`
    : sql`true`;
  const rows = await tx
    .select({ recipients: actionIntents.recipients })
    .from(actionIntents)
    .leftJoin(outboundActions, eq(outboundActions.intentId, actionIntents.id))
    .where(
      and(
        eq(actionIntents.agentId, agentId),
        excludeRunId ? sql`${actionIntents.runId} is distinct from ${excludeRunId}` : undefined,
        gte(actionIntents.createdAt, since),
        sql`(${actionIntents.actionType} <> ${X_REPLY_ACTION}
          or ${outboundActions.dispatchedAt} is not null
          or ${outboundActions.status} in ('sending', 'sent')
          or (${actionIntents.reviewStatus} is distinct from 'rejected'
            and ${actionIntents.decision} <> 'deny'
            and (${outboundActions.status} is null or ${outboundActions.status} = 'queued')
            and ${hasPriority}))`,
        sql`jsonb_exists_any(${actionIntents.recipients}, array[${sql.join(wantedRecipients, sql`, `)}]::text[])`,
      ),
    );

  const engaged = new Set<string>();
  for (const row of rows) {
    for (const recipient of row.recipients) {
      if (typeof recipient !== 'string' || !recipient.startsWith('x:')) continue;
      const authorId = recipient.slice(2);
      if (wanted.has(authorId)) engaged.add(authorId);
    }
  }
  return engaged;
}
