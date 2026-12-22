import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import type { Tx } from '@/lib/db';
import type { OutboundRow } from '@/lib/runtime/channels/types';
import { markOutboundStatus } from '@/lib/runtime/outbound/dispatch';
import { recordOutboundUsage } from '@/lib/runtime/outbound/usage';
import { schedulePublicationMetrics } from '@/lib/runtime/routines/metrics';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { parsePublication } from '@/lib/runtime/x/publication-input';
import { xReader, XReadLimitError } from '@/lib/runtime/x/reads';
import { xPostId } from '@/lib/runtime/x/reply-input';
import { actionIntents, outboundActions } from '@/lib/schema';

const timeline = z.object({
  data: z
    .array(
      z.object({
        id: xPostId,
        author_id: xPostId,
        text: z.string(),
        entities: z
          .object({
            urls: z.array(z.object({ url: z.string(), expanded_url: z.string() })).optional(),
          })
          .optional(),
        created_at: z.iso.datetime({ offset: true }),
        referenced_tweets: z.array(z.object({ type: z.string(), id: xPostId })).optional(),
      }),
    )
    .optional(),
  meta: z.object({ next_token: z.string().optional() }),
  errors: z.array(z.unknown()).optional(),
});
export async function reconcileThreadSegment(tx: Tx, row: OutboundRow, signal: AbortSignal) {
  const [intent] = await tx
    .select()
    .from(actionIntents)
    .where(and(eq(actionIntents.id, row.intentId), eq(actionIntents.agentId, row.agentId)));
  const plan = parsePublication(row.body, intent?.payload.richDraft === true);
  if (plan?.format !== 'thread' || !intent || !row.dispatchedAt) return;
  const credential = await getXUserToken(tx, row.agentId);
  if (
    !credential.token ||
    credential.connection.userId !== intent.payload.accountId ||
    credential.connection.connectionId !== intent.payload.connectionId
  )
    return;
  const url = new URL(
    'https://api.x.com/2/users/' + xPostId.parse(credential.connection.userId) + '/tweets',
  );
  const since = row.dispatchedAt.getTime() - 1000;
  url.searchParams.set('start_time', new Date(since).toISOString());
  url.searchParams.set('max_results', '20');
  url.searchParams.set('tweet.fields', 'author_id,created_at,referenced_tweets,entities');
  const response = await xReader(row.agentId, tx)(url, {
    headers: { Authorization: 'Bearer ' + credential.token },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
  }).catch((error: unknown) => (error instanceof XReadLimitError ? error : null));
  if (response instanceof XReadLimitError) return { deferUntil: response.renewsAt };
  const page = response?.ok
    ? timeline.safeParse(await response.json().catch(() => null)).data
    : undefined;
  const parent = row.threadPostIds.at(-1);
  const confirmed = new Set(row.threadPostIds);
  const matches = page?.data?.filter(
    (post) =>
      post.author_id === credential.connection.userId &&
      (post.text === plan.segments[row.threadPostIds.length] ||
        post.text.replace(
          /https:\/\/t\.co\/[A-Za-z0-9]+/g,
          (url) => post.entities?.urls?.find((entity) => entity.url === url)?.expanded_url ?? url,
        ) === plan.segments[row.threadPostIds.length]) &&
      post.referenced_tweets?.find((ref) => ref.type === 'replied_to')?.id === parent &&
      !confirmed.has(post.id) &&
      Date.parse(post.created_at) >= since &&
      Date.parse(post.created_at) <= since + 61_000,
  );
  if (!page || page.errors?.length || page.meta.next_token || matches?.length !== 1) {
    // Timeline lag cannot establish that a write failed. Only retry the read.
    if (Date.now() - since < 180000) return { deferUntil: new Date(Date.now() + 30000) };
    return;
  }
  const [match] = matches;
  const segments = [...row.threadPostIds, match.id];
  const finished = segments.length === plan.segments.length;
  await tx
    .update(outboundActions)
    .set({
      threadPostIds: segments,
      threadStartedAt: row.threadStartedAt ?? new Date(match.created_at),
    })
    .where(eq(outboundActions.id, row.id));
  await recordOutboundUsage(tx, row.agentId, 1, match.created_at.slice(0, 10));
  if (finished) {
    await schedulePublicationMetrics(tx, row, intent, new Date(match.created_at));
    await markOutboundStatus(tx, row.id, {
      status: 'sent',
      provider: 'x-api',
      providerMessageId: segments[0],
      providerResult: {
        reconciled: true,
        threadPostIds: segments,
        url: 'https://x.com/i/web/status/' + segments[0],
      },
      completedAt: new Date(),
      reason: null,
    });
    return { done: true } as const;
  }
  await markOutboundStatus(tx, row.id, {
    status: 'queued',
    dispatchedAt: null,
    dispatchAttempt: null,
    reason: 'Thread segment confirmed on X.',
  });
  return { deferUntil: new Date() };
}
