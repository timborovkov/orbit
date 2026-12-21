import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { db, type Tx } from '@/lib/db';
import { enqueueJob } from '@/lib/queue/jobs';
import type { JobRecord } from '@/lib/queue/types';
import { channelAction, channelAdapter } from '@/lib/runtime/channels/registry';
import type { ActionIntent, OutboundRow } from '@/lib/runtime/channels/types';
import { actionIntents, outboundActions, publicationMetrics } from '@/lib/schema';

export const PUBLICATION_METRICS_JOB = 'publication.metrics';
const snapshotHours = [1, 24] as const;
const snapshot = z.object({ outboundId: z.uuid(), hours: z.union([z.literal(1), z.literal(24)]) });

export type PublicationCounts = {
  impressions: number | null;
  likes: number | null;
  reposts: number | null;
  replies: number | null;
};

export function publicationRates(counts: PublicationCounts) {
  const { impressions, likes, reposts, replies } = counts;
  return {
    replyRate:
      impressions !== null && impressions > 0 && replies !== null ? replies / impressions : null,
    engagementRate:
      impressions !== null &&
      impressions > 0 &&
      likes !== null &&
      reposts !== null &&
      replies !== null
        ? (likes + reposts + replies) / impressions
        : null,
  };
}

function metricsReader(action: string) {
  const registered = channelAction(action);
  const publication = channelAdapter(registered?.channel)?.publication;
  return publication?.actionType === action ? publication.readMetrics : undefined;
}

export async function schedulePublicationMetrics(
  tx: Tx,
  outbound: OutboundRow,
  intent: ActionIntent,
  sentAt: Date,
) {
  if (!metricsReader(intent.actionType)) return;
  await Promise.all(
    snapshotHours.map((hours) =>
      enqueueJob(tx, {
        type: PUBLICATION_METRICS_JOB,
        payload: { agentId: outbound.agentId, outboundId: outbound.id, hours },
        idempotencyKey: `${PUBLICATION_METRICS_JOB}:${outbound.id}:${hours}`,
        availableAt: new Date(sentAt.getTime() + hours * 3600_000),
      }),
    ),
  );
}

export async function processPublicationMetrics(job: JobRecord, signal: AbortSignal) {
  const { outboundId, hours } = snapshot.parse(job.payload);
  const [record] = await db()
    .select({ outbound: outboundActions, intent: actionIntents })
    .from(outboundActions)
    .innerJoin(
      actionIntents,
      and(
        eq(outboundActions.intentId, actionIntents.id),
        eq(outboundActions.agentId, actionIntents.agentId),
      ),
    )
    .where(and(eq(outboundActions.id, outboundId), eq(outboundActions.status, 'sent')));
  if (!record?.outbound.providerMessageId || job.payload.agentId !== record.outbound.agentId)
    return;
  const [existing] = await db()
    .select({ id: publicationMetrics.outboundId })
    .from(publicationMetrics)
    .where(
      and(
        eq(publicationMetrics.outboundId, outboundId),
        eq(publicationMetrics.hoursAfterPost, hours),
      ),
    );
  const reader = metricsReader(record.intent.actionType);
  if (existing || !reader) return;
  const counts = await reader(record.intent, record.outbound.providerMessageId, signal);
  await db()
    .insert(publicationMetrics)
    .values({
      outboundId,
      hoursAfterPost: hours,
      observedAt: new Date(),
      ...(counts ?? { impressions: null, likes: null, reposts: null, replies: null }),
    })
    .onConflictDoNothing();
}
