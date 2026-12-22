import { and, eq, isNull, or } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { X_PROVIDER } from '@/lib/runtime/x/types';
import { sourceEvents } from '@/lib/schema';

/**
 * Record a post under the agent lock, before a provider cursor advances. Returns the row when it
 * is new, or when a post Orbit only knew from a search turns out to address the account.
 */
export async function persistXPost(
  tx: Tx,
  event: Omit<typeof sourceEvents.$inferInsert, 'provider'>,
) {
  const [existing] = await tx
    .select()
    .from(sourceEvents)
    .where(
      and(
        eq(sourceEvents.agentId, event.agentId),
        eq(sourceEvents.provider, X_PROVIDER),
        eq(sourceEvents.providerEventId, event.providerEventId),
        event.accountId
          ? or(eq(sourceEvents.accountId, event.accountId), isNull(sourceEvents.accountId))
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
  if (event.payload?.kind === 'feed-post') return;
  const addressed = Boolean(event.accountId && !existing.accountId);
  const payload = addressed
    ? { ...existing.payload, ...event.payload }
    : { ...event.payload, ...existing.payload };
  if (event.payload?.kind === 'own-post-quote' && event.payload.discoveryThread)
    payload.discoveryThread = event.payload.discoveryThread;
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
