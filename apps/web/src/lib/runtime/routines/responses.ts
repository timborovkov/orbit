import { createHash } from 'node:crypto';

import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Tx } from '@/lib/db';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import { configuredRoutine, defaultResponseDelaySeconds } from '@/lib/runtime/routines/settings';
import {
  actionIntents,
  configurations,
  outboundActions,
  routineResponses,
  runs,
} from '@/lib/schema';

export const inboundJobPriority = 10;
const supersededResponse = 'A newer message superseded this response.';
const disabledResponse = 'This response routine is disabled.';

export async function latestRoutineSetting(tx: Tx, agentId: string, routineId: string) {
  const [latest] = await tx
    .select({ config: configurations.config })
    .from(configurations)
    .where(eq(configurations.agentId, agentId))
    .orderBy(desc(configurations.version))
    .limit(1);
  return configuredRoutine(latest?.config, routineId);
}

type Source = {
  agentId: string;
  routineId: string;
  sourceId: string;
  receivedAt: Date;
  occurredAt?: Date;
  conversation: readonly string[];
};

function responseSource(input: Pick<Source, 'agentId' | 'routineId' | 'sourceId'>) {
  return and(
    eq(routineResponses.agentId, input.agentId),
    eq(routineResponses.routineId, input.routineId),
    eq(routineResponses.sourceId, input.sourceId),
  );
}

/** Call under the agent lock, before scheduling evaluation. */
export async function registerRoutineResponse(tx: Tx, input: Source) {
  const setting = await latestRoutineSetting(tx, input.agentId, input.routineId);
  if (setting.enabled === false || setting.mode === 'disabled') return disabledResponse;
  const { agentId, routineId, sourceId, receivedAt } = input;
  const [existing] = await tx.select().from(routineResponses).where(responseSource(input));
  if (existing) return existing.supersededAt ? supersededResponse : undefined;
  const conversationKey = createHash('sha256')
    .update(JSON.stringify(input.conversation))
    .digest('hex');
  const group = and(
    eq(routineResponses.agentId, agentId),
    eq(routineResponses.routineId, routineId),
    eq(routineResponses.conversationKey, conversationKey),
    isNull(routineResponses.supersededAt),
  );
  const [previous] = await tx
    .select()
    .from(routineResponses)
    .where(group)
    .orderBy(
      desc(routineResponses.occurredAt),
      desc(routineResponses.receivedAt),
      sql`${routineResponses.sentAt} ASC NULLS FIRST`,
    )
    .limit(1);
  const now = new Date();
  const occurredAt = input.occurredAt ?? receivedAt;
  const older = previous && previous.occurredAt > occurredAt;
  let eligibleAt = new Date(
    receivedAt.getTime() + (setting.delaySeconds ?? defaultResponseDelaySeconds) * 1000,
  );
  if (previous && !older && !previous.sentAt) {
    const [pending] = await tx
      .select({ id: actionIntents.id })
      .from(actionIntents)
      .leftJoin(outboundActions, eq(outboundActions.intentId, actionIntents.id))
      .where(
        and(
          eq(actionIntents.agentId, agentId),
          sql`${actionIntents.payload}->>'routineResponseId' = ${previous.sourceId}`,
          sql`(${actionIntents.reviewStatus} = 'pending' OR ${outboundActions.status} IN ('queued', 'sending'))`,
        ),
      )
      .limit(1);
    const [run] = previous.runId
      ? await tx.select({ status: runs.status }).from(runs).where(eq(runs.id, previous.runId))
      : [];
    if (
      previous.eligibleAt > now ||
      pending ||
      run?.status === 'queued' ||
      run?.status === 'running'
    )
      eligibleAt = previous.eligibleAt;
    await tx.update(routineResponses).set({ supersededAt: now }).where(responseSource(previous));
    const reviews = await tx
      .select()
      .from(actionIntents)
      .where(
        and(
          eq(actionIntents.agentId, agentId),
          eq(actionIntents.reviewStatus, 'pending'),
          sql`${actionIntents.payload}->>'routineResponseId' = ${previous.sourceId}`,
        ),
      );
    if (reviews.length) {
      const { lockApprovalAgent, recordApprovalReviews, settleApprovalRun } =
        await import('@/lib/runtime/approval-work');
      const agent = await lockApprovalAgent(tx, agentId);
      if (agent) {
        await recordApprovalReviews(tx, reviews, {
          actor: 'system:routines',
          agentName: agent.name,
          status: 'rejected',
          reason: supersededResponse,
          now,
        });
        const runIds = new Set(reviews.flatMap(({ runId }) => (runId ? [runId] : [])));
        await Promise.all(
          [...runIds].map((id) => settleApprovalRun(tx, agent, id, 'system:routines')),
        );
      }
    }
  }
  await tx.insert(routineResponses).values({
    agentId,
    routineId,
    sourceId,
    receivedAt,
    occurredAt,
    conversationKey,
    eligibleAt,
    supersededAt: older ? now : null,
  });
  return older ? supersededResponse : undefined;
}

export async function bindRoutineResponse(
  tx: Tx,
  source: Pick<Source, 'agentId' | 'routineId' | 'sourceId'>,
  runId: string,
) {
  await tx.update(routineResponses).set({ runId }).where(responseSource(source));
}

export async function routineResponseStatus(
  tx: Tx,
  source: Pick<Source, 'agentId' | 'routineId' | 'sourceId'>,
) {
  const [response] = await tx.select().from(routineResponses).where(responseSource(source));
  if (response?.supersededAt) return supersededResponse;
  if (response) {
    const setting = await latestRoutineSetting(tx, source.agentId, source.routineId);
    if (setting.enabled === false || setting.mode === 'disabled') return disabledResponse;
  }
}

type PotentialResponse = {
  agentId: string;
  type: string;
  runId?: string | null;
  targetRunId?: string | null;
  payload?: Record<string, unknown>;
  introductionWork?: boolean;
};

export async function routineResponsePolicy(tx: Tx, input: PotentialResponse) {
  const routine = channelRoutines().find(
    (row) => row.trigger === 'inbound' && row.action === input.type,
  );
  if (!routine) return {};
  const source = z
    .uuid()
    .safeParse(routine.sourceField ? input.payload?.[routine.sourceField] : undefined);
  const runId = input.targetRunId ?? input.runId;
  const selector = routine.sourceField
    ? source.success
      ? eq(routineResponses.sourceId, source.data)
      : undefined
    : runId
      ? eq(routineResponses.runId, runId)
      : undefined;
  const [bound] = selector
    ? await tx
        .select()
        .from(routineResponses)
        .where(
          and(
            eq(routineResponses.agentId, input.agentId),
            eq(routineResponses.routineId, routine.id),
            selector,
          ),
        )
        .limit(1)
    : [];
  // Manual replies and scheduled follow-ups can reference the same source. Only
  // the run started by the incoming event inherits its response deadline.
  const response = bound?.runId === input.runId ? bound : undefined;
  const settings = await latestRoutineSetting(tx, input.agentId, routine.id);
  const disabled = response && (settings.mode === 'disabled' || settings.enabled === false);
  const trustedRun = response?.runId && response.runId === input.runId && !input.introductionWork;
  return {
    response,
    automatic: Boolean(
      routine.approvalOutsideRoutine && settings.mode === 'automatic' && trustedRun,
    ),
    error: response?.supersededAt ? supersededResponse : disabled ? disabledResponse : undefined,
    requiresApproval: Boolean(
      (response && settings.mode === 'approval') ||
      (routine.approvalOutsideRoutine && !(settings.mode === 'automatic' && trustedRun)),
    ),
  };
}

export async function recordRoutineResponseSent(
  tx: Tx,
  response: typeof routineResponses.$inferSelect,
  now: Date,
) {
  await tx.update(routineResponses).set({ sentAt: now }).where(responseSource(response));
}
