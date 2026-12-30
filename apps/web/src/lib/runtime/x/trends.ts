import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import type { Session } from '@/lib/runtime/sessions/types';
import { xFailure } from '@/lib/runtime/x/credits';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { xReader } from '@/lib/runtime/x/reads';
import { xReplyCredentials } from '@/lib/schema';

const trends = z.object({
  data: z.array(
    z.object({ trend_name: z.string().min(1).max(300), post_count: z.string().max(40).optional() }),
  ),
});

/** What X shows as trending for the agent's account. The administrator sees the latest answer. */
export async function readXTrends(
  { agentId, simulated }: Pick<Session, 'agentId' | 'simulated'>,
  signal: AbortSignal,
) {
  const credential = await db().transaction((tx) => getXUserToken(tx, agentId));
  if (!credential.token) return { error: 'An administrator must connect or reconnect X.' };
  const url = new URL('https://api.x.com/2/users/personalized_trends');
  url.searchParams.set('personalized_trend.fields', 'trend_name,post_count');
  url.searchParams.set('max_results', '10');
  const response = await xReader(agentId)(url, {
    headers: { Authorization: 'Bearer ' + credential.token },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
  });
  if (!response.ok)
    return {
      error:
        response.status === 403
          ? 'This X account has no access to trends.'
          : xFailure(response.status, 'X trends are unavailable.'),
    };
  const page = trends.parse(await response.json());
  const now = Date.now();
  const signals = page.data.slice(0, 10).map(({ trend_name, post_count }) => ({
    source: 'X personalized trends',
    topic: trend_name,
    evidence: post_count ? `${post_count} posts reported by X.` : 'Trending for this account.',
    observedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 3600_000).toISOString(),
  }));
  // A test leaves no trace.
  if (!simulated)
    await db()
      .update(xReplyCredentials)
      .set({ trendSnapshot: { availability: 'Verified', signals } })
      .where(
        and(
          eq(xReplyCredentials.agentId, agentId),
          eq(xReplyCredentials.connectionId, credential.connection.connectionId),
        ),
      );
  return { trends: signals.map(({ topic, evidence }) => ({ topic, evidence })) };
}
