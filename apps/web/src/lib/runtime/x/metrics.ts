import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/lib/db';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import type { ChannelAdapter } from '@/lib/runtime/channels/types';
import { RetryableInfrastructureError } from '@/lib/runtime/errors';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { xReader, XReadLimitError } from '@/lib/runtime/x/reads';
import { xPostId } from '@/lib/runtime/x/reply-input';
import { xRetryAt } from '@/lib/runtime/x/reply-provider';
import { xReplyCredentials } from '@/lib/schema';

const count = z.number().int().nonnegative().optional();
const result = z.object({
  data: z.object({
    id: xPostId,
    author_id: xPostId,
    public_metrics: z
      .object({
        impression_count: count,
        like_count: count,
        retweet_count: count,
        reply_count: count,
      })
      .optional(),
  }),
});

export const readXPublicationMetrics: NonNullable<
  NonNullable<ChannelAdapter['publication']>['readMetrics']
> = async (intent, providerId, signal) => {
  const credential = await db().transaction(async (tx) => {
    if (!(await lockApprovalAgent(tx, intent.agentId))) return;
    const [connection] = await tx
      .select({ userId: xReplyCredentials.userId, id: xReplyCredentials.connectionId })
      .from(xReplyCredentials)
      .where(eq(xReplyCredentials.agentId, intent.agentId));
    if (
      !connection ||
      connection.userId !== intent.payload.accountId ||
      connection.id !== intent.payload.connectionId
    )
      return;
    return getXUserToken(tx, intent.agentId);
  });
  if (!credential?.token) {
    if (credential?.retryable)
      throw new RetryableInfrastructureError(
        'X authorization is temporarily unavailable.',
        credential.retryAt,
      );
    return null;
  }
  const url = new URL('https://api.x.com/2/tweets/' + xPostId.parse(providerId));
  url.searchParams.set('tweet.fields', 'author_id,public_metrics');
  const response = await xReader(intent.agentId)(url, {
    headers: { Authorization: 'Bearer ' + credential.token, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  }).catch((error: unknown) => {
    if (error instanceof XReadLimitError)
      throw new RetryableInfrastructureError(error.message, error.renewsAt);
    return null;
  });
  if (!response || response.status === 429 || response.status >= 500)
    throw new RetryableInfrastructureError(
      'X metrics are temporarily unavailable.',
      response ? xRetryAt(response) : undefined,
    );
  if (!response.ok) return null;
  const parsed = result.safeParse(await response.json().catch(() => null));
  if (
    !parsed.success ||
    parsed.data.data.id !== providerId ||
    parsed.data.data.author_id !== credential.connection.userId
  )
    return null;
  const metrics = parsed.data.data.public_metrics;
  return {
    impressions: metrics?.impression_count ?? null,
    likes: metrics?.like_count ?? null,
    reposts: metrics?.retweet_count ?? null,
    replies: metrics?.reply_count ?? null,
  };
};
