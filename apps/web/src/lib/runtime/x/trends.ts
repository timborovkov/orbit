import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { xReplyCredentials } from '@/lib/schema';

export async function observedTrends(agentId: string, watches: string[], now: Date) {
  if (!watches.length) return [];
  // Compare provider creation times to avoid treating a paginated backfill as a spike.
  const result = await db().execute<{
    topic: string;
    recent: number;
    baseline: number;
    latest: string;
    example: string;
  }>(sql`
    select topic, count(*) filter(where provider_created_at > ${now.toISOString()}::timestamptz - interval '1 hour')::int as recent,
      count(*) filter(where provider_created_at <= ${now.toISOString()}::timestamptz - interval '1 hour')::int as baseline,
      max(provider_created_at)::text as latest, (array_agg(provider_event_id order by provider_created_at desc))[1] as example
    from source_events cross join lateral jsonb_array_elements_text(case when jsonb_typeof(payload->'discoveryQueries')='array' then payload->'discoveryQueries' else '[]'::jsonb end) as q(topic)
    where agent_id=${agentId} and provider='x' and topic in (${sql.join(
      watches.map((w) => sql`${w}`),
      sql`, `,
    )})
      and provider_created_at between ${now.toISOString()}::timestamptz - interval '25 hours' and ${now.toISOString()}::timestamptz
    group by topic order by recent desc, topic limit 10`);
  return result
    .filter((row) => row.baseline >= 3 && row.recent >= 3 && row.recent >= (2 * row.baseline) / 24)
    .map((row) => ({
      source: 'Watched search',
      topic: row.topic,
      observedAt: row.latest,
      evidence:
        row.recent +
        ' observed posts in the last hour; ' +
        row.baseline +
        ' in the preceding 24 hours.',
      example: 'https://x.com/i/web/status/' + row.example,
      expiresAt: new Date(Date.parse(row.latest) + 3600000).toISOString(),
    }));
}
async function personalizedTrends(agentId: string, accountId: unknown, signal: AbortSignal) {
  const token = await db().transaction(async (tx) => {
    if (!(await lockApprovalAgent(tx, agentId))) return;
    const credential = await getXUserToken(tx, agentId);
    return credential.connection?.userId === accountId ? credential.token : undefined;
  });
  if (!token) return { availability: 'Account unavailable', signals: [] };
  const url = new URL('https://api.x.com/2/users/personalized_trends');
  url.searchParams.set(
    'personalized_trend.fields',
    'trend_name,post_count,category,trending_since',
  );
  const response = await fetch(url, {
    headers: { Authorization: 'Bearer ' + token },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
  }).catch(() => null);
  signal.throwIfAborted();
  if (!response?.ok)
    return {
      availability: response?.status === 403 ? 'Access denied' : 'Feed unavailable',
      signals: [],
    };
  const data = z
    .object({
      data: z.array(
        z.object({
          trend_name: z.string().min(1).max(300),
          post_count: z.string().max(40).optional(),
        }),
      ),
    })
    .safeParse(await response.json().catch(() => null));
  if (!data.success) return { availability: 'Invalid feed response', signals: [] };
  const now = Date.now();
  return {
    availability: 'Verified',
    signals: data.data.data.slice(0, 10).map((t) => ({
      source: 'X personalized trends',
      topic: t.trend_name,
      evidence: t.post_count
        ? t.post_count + ' posts reported by X.'
        : 'Reported by the account’s personalized trend feed.',
      observedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 3600000).toISOString(),
    })),
  };
}

export async function publicationTrends(
  agentId: string,
  accountId: unknown,
  connectionId: unknown,
  watches: string[],
  provider: boolean,
  signal: AbortSignal,
) {
  if (typeof accountId !== 'string' || typeof connectionId !== 'string') return;
  const [watched, feed] = await Promise.all([
    observedTrends(agentId, watches, new Date()),
    provider ? personalizedTrends(agentId, accountId, signal) : undefined,
  ]);
  const unique = new Map(
    [...watched, ...(feed?.signals ?? [])].map((s) => [s.source + '\n' + s.topic.toLowerCase(), s]),
  );
  const snapshot = { availability: feed?.availability, signals: [...unique.values()] };
  await db()
    .update(xReplyCredentials)
    .set({ trendSnapshot: snapshot })
    .where(
      and(
        eq(xReplyCredentials.agentId, agentId),
        eq(xReplyCredentials.userId, accountId),
        eq(xReplyCredentials.connectionId, connectionId),
      ),
    );
  return snapshot;
}
