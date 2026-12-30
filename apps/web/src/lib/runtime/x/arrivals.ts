import { and, asc, eq, gte, inArray, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { inOrder } from '@/lib/in-order';
import { isDoNotContact } from '@/lib/policy/do-not-contact';
import { postToMission } from '@/lib/runtime/sessions/store';
import { persistXPost } from '@/lib/runtime/x/source-events';
import { X_ARRIVAL_KINDS, X_PROVIDER } from '@/lib/runtime/x/types';
import { sourceEvents } from '@/lib/schema';

type SourceEvent = typeof sourceEvents.$inferSelect;
export type ArrivalKind = (typeof X_ARRIVAL_KINDS)[number];

/** An older post is history. The agent can still read it, but it does not interrupt. */
export const arrivalWindowMs = 48 * 3600_000;

const eventTypes: Record<ArrivalKind, string> = {
  mention: 'x mention',
  'own-post-reply': 'x reply under your post',
  'own-post-quote': 'x quote of your post',
};

/** What the agent needs to understand and answer a post, with the id its tools take. */
function describeXPost(source: SourceEvent) {
  const { payload } = source;
  return {
    postId: source.providerEventId,
    conversationId: source.threadId ?? undefined,
    author: {
      id: source.authorId ?? undefined,
      username: source.authorUsername ?? undefined,
      name: source.authorName ?? undefined,
    },
    postedAt: source.providerCreatedAt?.toISOString(),
    text: source.text,
    answers: payload.threadParent,
    thread: payload.discoveryThread,
    media: payload.mediaContext,
    cannotReply: payload.replyRestriction ?? undefined,
  };
}

async function deliverXArrival(tx: Tx, source: SourceEvent) {
  if (source.authorId && (await isDoNotContact(tx, `x:${source.authorId}`))) {
    await tx
      .update(sourceEvents)
      .set({
        admissionStatus: 'rejected',
        admissionReason: 'The author is on the do-not-contact list.',
      })
      .where(eq(sourceEvents.id, source.id));
    return;
  }
  await postToMission(tx, source.agentId, {
    key: `x:${source.providerEventId}`,
    source: 'external',
    type: eventTypes[source.payload.kind as ArrivalKind],
    body: JSON.stringify(describeXPost(source)),
  });
  await tx
    .update(sourceEvents)
    .set({ admissionStatus: 'admitted', admissionReason: null })
    .where(eq(sourceEvents.id, source.id));
}

/** Record a post that addressed the account and tell the agent, in the caller's transaction. */
export async function recordXArrival(
  tx: Tx,
  event: Omit<typeof sourceEvents.$inferInsert, 'provider'> & {
    payload: { kind: ArrivalKind } & Record<string, unknown>;
  },
) {
  const source = await persistXPost(tx, event);
  if (source) await deliverXArrival(tx, source);
}

/** Hand over posts that were recorded but were still waiting for a run when sessions took over. */
export async function deliverWaitingXArrivals(tx: Tx, agentId: string, accountId: string) {
  const waiting = await tx
    .select()
    .from(sourceEvents)
    .where(
      and(
        eq(sourceEvents.agentId, agentId),
        eq(sourceEvents.provider, X_PROVIDER),
        eq(sourceEvents.accountId, accountId),
        inArray(sourceEvents.admissionStatus, ['pending', 'deferred']),
        inArray(sql`${sourceEvents.payload}->>'kind'`, [...X_ARRIVAL_KINDS]),
        gte(sourceEvents.providerCreatedAt, new Date(Date.now() - arrivalWindowMs)),
      ),
    )
    .orderBy(asc(sourceEvents.providerCreatedAt))
    .limit(50);
  await inOrder(waiting, (source) => deliverXArrival(tx, source));
}
