import { and, eq, isNull, or } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { X_PROVIDER } from '@/lib/runtime/x/types';
import { sourceEvents } from '@/lib/schema';

const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : [];

/**
 * Record a post under the agent lock, before a provider cursor advances. Returns the row when it
 * is new, or when a post Orbit only knew from a search turns out to address the account.
 */
export async function persistXPost(
  tx: Tx,
  event: Omit<typeof sourceEvents.$inferInsert, 'provider'>,
) {
  const { payload: seen } = event;
  const found = seen.kind === 'feed-post';
  const account = event.accountId ?? (typeof seen.accountId === 'string' ? seen.accountId : null);
  const [existing] = await tx
    .select()
    .from(sourceEvents)
    .where(
      and(
        eq(sourceEvents.agentId, event.agentId),
        eq(sourceEvents.provider, X_PROVIDER),
        eq(sourceEvents.providerEventId, event.providerEventId),
        account
          ? or(eq(sourceEvents.accountId, account), isNull(sourceEvents.accountId))
          : undefined,
      ),
    )
    .orderBy(sourceEvents.accountId)
    .limit(1);
  if (!existing) {
    const [source] = await tx
      .insert(sourceEvents)
      .values({ ...event, provider: X_PROVIDER })
      .onConflictDoNothing()
      .returning();
    return source;
  }
  if (found) {
    // Reading a post again binds it to the account that is connected now, so that it can be
    // answered, and notes the search, so that its next run asks only for newer posts.
    const queries = new Set([
      ...strings(existing.payload.discoveryQueries),
      ...strings(seen.discoveryQueries),
    ]);
    await tx
      .update(sourceEvents)
      .set({
        payload: {
          ...existing.payload,
          ...(account && { connectionId: seen.connectionId }),
          ...(account &&
            !existing.accountId && {
              accountId: account,
              replyRestriction: seen.replyRestriction,
            }),
          ...(queries.size && { discoveryQueries: [...queries] }),
        },
      })
      .where(eq(sourceEvents.id, existing.id));
    return;
  }
  const addressed = Boolean(event.accountId && !existing.accountId);
  const payload: typeof seen = addressed
    ? { ...existing.payload, ...seen }
    : { ...seen, ...existing.payload, connectionId: seen.connectionId };
  if (seen.kind === 'own-post-quote' && seen.discoveryThread)
    payload.discoveryThread = seen.discoveryThread;
  const [updated] = await tx
    .update(sourceEvents)
    .set({
      payload,
      accountId: existing.accountId ?? event.accountId,
      threadId: existing.threadId ?? event.threadId,
      authorId: existing.authorId ?? event.authorId,
      // Searches save posts without author profiles; a later sighting fills them in.
      authorUsername: existing.authorUsername ?? event.authorUsername,
      authorName: existing.authorName ?? event.authorName,
      providerCreatedAt: existing.providerCreatedAt ?? event.providerCreatedAt,
      ...(addressed && !existing.runId
        ? { admissionStatus: 'pending' as const, admissionReason: null }
        : {}),
    })
    .where(eq(sourceEvents.id, existing.id))
    .returning();
  return addressed ? updated : undefined;
}
