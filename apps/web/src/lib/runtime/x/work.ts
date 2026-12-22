import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

import { db, type Tx } from '@/lib/db';
import { activeJobClaim, enqueueJob } from '@/lib/queue/jobs';
import type { EnqueueInput, JobRecord } from '@/lib/queue/types';
import { activeConfiguration } from '@/lib/runtime/active-configuration';
import { lockApprovalAgent, recordApprovalReviews } from '@/lib/runtime/approval-work';
import { latestRoutineSetting } from '@/lib/runtime/routines/responses';
import {
  configuredRoutine,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { DM_ACTION, DM_POLL } from '@/lib/runtime/x/dm/input';
import { xPublishingSettings } from '@/lib/runtime/x/publication-input';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { X_FOLLOWING_JOB, X_MENTIONS_JOB, X_OWN_REPLIES_JOB } from '@/lib/runtime/x/types';
import { actionIntents, agents, configurations, jobs, xReplyCredentials } from '@/lib/schema';

type Connection = typeof xReplyCredentials.$inferSelect;

async function loadConnection(tx: Tx, agentId: string) {
  const [connection] = await tx
    .select()
    .from(xReplyCredentials)
    .where(eq(xReplyCredentials.agentId, agentId));
  return connection;
}

/** Whether posts that address the account go to the agent. */
export function readsXReplies({
  agent,
  repliesEnabled,
}: Pick<NonNullable<Awaited<ReturnType<typeof lockXWork>>>, 'agent' | 'repliesEnabled'>) {
  return (
    repliesEnabled && (agent.manualXReplyReview || agent.enabledTools.includes(X_REPLY_ACTION))
  );
}

/** Each check waits on its own while the agent has no use for it, and reads nothing meanwhile. */
export async function scheduleXWork(tx: Tx, agentId: string, reset = false, only?: string) {
  const connection = await loadConnection(tx, agentId);
  if (!connection) return;
  const checks = [
    [DM_POLL, connection.dmEnabledAt !== null],
    [X_MENTIONS_JOB, true],
    [X_OWN_REPLIES_JOB, true],
    [
      X_FOLLOWING_JOB,
      ['follows.read', 'follows.write'].every((scope) => connection.oauthScopes.includes(scope)),
    ],
  ] as const;
  await Promise.all(
    checks.map(async ([type, needed]) => {
      if (only && type !== only) return;
      if (reset && !only && type === DM_POLL) return;
      await scheduleXCheck(
        tx,
        {
          type,
          payload: { agentId, connectionId: connection.connectionId },
          idempotencyKey: `${type}:${agentId}:${connection.connectionId}`,
          maxAttempts: 20,
        },
        needed,
        reset,
      );
    }),
  );
}

/** One job per check. It keeps its due time unless `reset` asks for a check now. */
async function scheduleXCheck(
  tx: Tx,
  input: Omit<EnqueueInput, 'idempotencyKey'> & { idempotencyKey: string },
  needed: boolean,
  reset: boolean,
) {
  const [existing] = await tx
    .select()
    .from(jobs)
    .where(eq(jobs.idempotencyKey, input.idempotencyKey));
  if (existing) {
    const open = existing.status === 'pending' || existing.status === 'claimed';
    if (open && needed && !reset) return;
    await tx
      .update(jobs)
      .set({
        idempotencyKey: null,
        ...(open ? { status: 'cancelled' as const, finishedAt: new Date() } : {}),
      })
      .where(eq(jobs.id, existing.id));
  }
  if (needed) await enqueueJob(tx, input);
}

export const xReadLimitResult =
  'Today’s X read limit is reached. Orbit checks again when it renews.';

/** Show the administrator how the last check went. */
export async function recordXPoll(
  connection: Pick<Connection, 'agentId' | 'connectionId'>,
  result: Partial<Connection>,
) {
  await db()
    .update(xReplyCredentials)
    .set(result)
    .where(
      and(
        eq(xReplyCredentials.agentId, connection.agentId),
        eq(xReplyCredentials.connectionId, connection.connectionId),
      ),
    );
}

export async function xPublicationSettings(tx: Tx, connection: Connection) {
  const settings = await latestRoutineSetting(tx, connection.agentId, X_PUBLISH_ROUTINE);
  const interval = xPublishingSettings.shape.postIntervalHours.safeParse(settings.intervalHours);
  const intervalHours = interval.success ? interval.data : connection.postIntervalHours;
  const mode = settings.mode ?? (connection.postAutomatic ? 'automatic' : 'approval');
  return {
    enabled: settings.enabled !== false && mode !== 'disabled',
    mode,
    intervalHours,
    editorialPolicy: settings.editorialPolicy,
    explicitlyEnabled: settings.enabled === true,
  };
}

const workPayload = z.object({
  agentId: z.uuid(),
  connectionId: z.uuid(),
});

export async function lockXWork(tx: Tx, job: JobRecord) {
  const { agentId, connectionId } = workPayload.parse(job.payload);
  const agent = await lockApprovalAgent(tx, agentId);
  if (!agent) return;
  const [claim] = await tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(activeJobClaim(job.id, job.claimedBy ?? '', job))
    .for('update');
  if (!claim) return;
  const [connection, [configuration]] = await Promise.all([
    loadConnection(tx, agentId),
    tx
      .select({ config: configurations.config, version: configurations.version })
      .from(configurations)
      .where(activeConfiguration(agentId))
      .orderBy(desc(configurations.version))
      .limit(1),
  ]);
  if (!connection || connection.connectionId !== connectionId || !configuration) return;
  // A setting saved for an account that was connected before does not apply to this one.
  const setting =
    configuration.version >= connection.routineMinVersion
      ? configuredRoutine(configuration.config, X_REPLY_ROUTINE).enabled
      : undefined;
  return { agent, connection, repliesEnabled: setting ?? connection.mentionsEnabled };
}

export async function cancelXWork(tx: Tx, agentId: string, agentName: string, actor: string) {
  const pending = await tx
    .select({
      id: actionIntents.id,
      agentId: actionIntents.agentId,
      runId: actionIntents.runId,
      actionType: actionIntents.actionType,
    })
    .from(actionIntents)
    .where(
      and(
        eq(actionIntents.agentId, agentId),
        eq(actionIntents.actionType, DM_ACTION),
        eq(actionIntents.reviewStatus, 'pending'),
      ),
    );
  await recordApprovalReviews(tx, pending, {
    actor,
    agentName,
    status: 'rejected',
    reason: 'The original X DM connection was removed.',
    now: new Date(),
  });
  await tx
    .update(agents)
    .set({ enabledTools: sql`${agents.enabledTools} - ${DM_ACTION}::text` })
    .where(eq(agents.id, agentId));
  // Preserve the original binding of replies saved before connection IDs existed.
  await tx
    .update(actionIntents)
    .set({
      payload: sql`${actionIntents.payload} || jsonb_build_object('connectionId', ${xReplyCredentials.connectionId})`,
    })
    .from(xReplyCredentials)
    .where(
      and(
        eq(actionIntents.agentId, agentId),
        eq(actionIntents.agentId, xReplyCredentials.agentId),
        eq(actionIntents.actionType, X_REPLY_ACTION),
        sql`${actionIntents.payload}->>'xUserId' = ${xReplyCredentials.userId}`,
        sql`NOT (${actionIntents.payload} ? 'connectionId')`,
      ),
    );
  await tx
    .update(jobs)
    .set({ status: 'cancelled', finishedAt: new Date(), idempotencyKey: null })
    .where(
      and(
        inArray(jobs.type, [X_MENTIONS_JOB, X_OWN_REPLIES_JOB, X_FOLLOWING_JOB, DM_POLL]),
        inArray(jobs.status, ['pending', 'claimed']),
        sql`${jobs.payload}->>'agentId' = ${agentId}`,
      ),
    );
}
