import { and, eq, gte, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { actionIntents } from '@/lib/schema';

/**
 * Author provider IDs this agent already engaged (any action intent targeting them)
 * within the lookback window. Uses recipient form `x:{authorId}`.
 */
export async function loadRecentlyEngagedAuthorIds(
  tx: Tx,
  agentId: string,
  authorIds: string[],
  withinHours: number,
  now = new Date(),
  excludeRunId?: string,
): Promise<Set<string>> {
  const wanted = new Set(authorIds.filter(Boolean));
  if (!wanted.size) return new Set();

  const since = new Date(now.getTime() - Math.max(1, withinHours) * 60 * 60 * 1000);
  const wantedRecipients = [...wanted].map((authorId) => sql`${`x:${authorId}`}`);
  const rows = await tx
    .select({ recipients: actionIntents.recipients })
    .from(actionIntents)
    .where(
      and(
        eq(actionIntents.agentId, agentId),
        excludeRunId ? sql`${actionIntents.runId} is distinct from ${excludeRunId}` : undefined,
        gte(actionIntents.createdAt, since),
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
