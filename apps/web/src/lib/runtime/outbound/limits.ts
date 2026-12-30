import { and, desc, eq, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { activeConfiguration } from '@/lib/runtime/active-configuration';
import { agentTimeZone } from '@/lib/runtime/agent-clock';
import { configSchema, defaultLimits } from '@/lib/runtime/config';
import { addDays, fromLocal, localClock, windowEnd } from '@/lib/runtime/time-zone';
import { actionIntents, configurations, outboundActions } from '@/lib/schema';

type Action = { type: string; payload?: Record<string, unknown> };

/** Something the agent publishes itself, through an API or its browser. Replies do not count. */
const publishes = ({ type, payload }: Action) =>
  type === 'x.post' || (type === 'browser.submit' && payload?.kind === 'post');
const isPost = sql`(${actionIntents.actionType} = 'x.post' OR (${actionIntents.actionType} = 'browser.submit' AND ${actionIntents.payload}->>'kind' = 'post'))`;

async function activeLimits(tx: Tx, agentId: string) {
  const [row] = await tx
    .select({ config: configurations.config })
    .from(configurations)
    .where(activeConfiguration(agentId))
    .orderBy(desc(configurations.version))
    .limit(1);
  if (!row) return { limits: defaultLimits, timeZone: 'UTC' };
  const config = configSchema.parse(row.config);
  return { limits: config.limits ?? defaultLimits, timeZone: agentTimeZone(config) };
}

/** Why the administrator's limits hold a delivery back, and until when. */
export async function limitDelay(
  tx: Tx,
  agentId: string,
  action: Action,
  outboundId?: string,
  now = new Date(),
): Promise<{ until: Date; reason: string } | undefined> {
  const { limits, timeZone } = await activeLimits(tx, agentId);
  const quietEnd = limits.quietHours && windowEnd(now, limits.quietHours, timeZone);
  if (quietEnd) return { until: quietEnd, reason: 'Waiting for quiet hours to end.' };
  if (!publishes(action) || !(limits.maxPostsPerDay || limits.postSpacingHours)) return;
  const publishedAt =
    sql<Date>`coalesce(${outboundActions.threadStartedAt}, ${outboundActions.dispatchedAt})`.mapWith(
      outboundActions.dispatchedAt,
    );
  const published = await tx
    .select({ at: publishedAt })
    .from(outboundActions)
    .innerJoin(actionIntents, eq(actionIntents.id, outboundActions.intentId))
    .where(
      and(
        eq(outboundActions.agentId, agentId),
        isPost,
        outboundId ? ne(outboundActions.id, outboundId) : undefined,
        sql`${publishedAt} >= ${new Date(now.getTime() - 8 * 86_400_000).toISOString()}`,
        or(
          isNotNull(outboundActions.threadStartedAt),
          inArray(outboundActions.status, ['sending', 'sent']),
          // The provider may have published it before the connection failed.
          and(
            eq(outboundActions.status, 'failed'),
            isNotNull(outboundActions.dispatchAttempt),
            sql`${outboundActions.providerResult}->>'status' IS NULL`,
          ),
        ),
      ),
    )
    .orderBy(desc(publishedAt));
  const { day } = localClock(now, timeZone);
  const today = published.filter(({ at }) => localClock(at, timeZone).day === day);
  if (limits.maxPostsPerDay && today.length >= limits.maxPostsPerDay)
    return {
      until: fromLocal(addDays(day, 1), '00:00', timeZone),
      reason: 'Waiting for tomorrow, because today’s posts are used up.',
    };
  const last = published.at(0)?.at.getTime();
  const spaced = last && last + (limits.postSpacingHours ?? 0) * 3_600_000;
  if (spaced && spaced > now.getTime())
    return { until: new Date(spaced), reason: 'Waiting for the time between two posts to pass.' };
}

/** Refuses another post while a full day's worth is still waiting to go out. */
export async function postLimitRefusal(tx: Tx, agentId: string, action: Action) {
  if (!publishes(action)) return null;
  const { maxPostsPerDay } = (await activeLimits(tx, agentId)).limits;
  if (!maxPostsPerDay) return null;
  const [{ waiting }] = await tx
    .select({ waiting: sql<number>`count(*)::int` })
    .from(actionIntents)
    .leftJoin(outboundActions, eq(outboundActions.intentId, actionIntents.id))
    .where(
      and(
        eq(actionIntents.agentId, agentId),
        isPost,
        or(eq(actionIntents.reviewStatus, 'pending'), eq(outboundActions.status, 'queued')),
      ),
    );
  return waiting >= maxPostsPerDay
    ? `${waiting} ${waiting === 1 ? 'post is' : 'posts are'} already waiting, and the limit is ${maxPostsPerDay} a day. Wait, or withdraw one.`
    : null;
}
