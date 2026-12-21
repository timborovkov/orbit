import { and, eq, inArray, lt } from 'drizzle-orm';

import {
  type BudgetSnapshot,
  budgetViolationMessage,
  checkRequestBudgets,
  parseBudgets,
} from '@/lib/budgets';
import { db, type Tx } from '@/lib/db';
import { canEnqueueSimulation } from '@/lib/lifecycle';
import { requirePrincipalScope } from '@/lib/principal';
import { enqueueJob } from '@/lib/queue/jobs';
import { recordApprovalReviews } from '@/lib/runtime/approval-work';
import { channelForRun } from '@/lib/runtime/channels/registry';
import { concurrencyBusyMessage, laneForOrigin, laneHasCapacity } from '@/lib/runtime/run-lanes';
import { SIMULATION_JOB_TYPE } from '@/lib/runtime/simulation';
import { actionIntents, agents, configurations, jobs, runs, usageCounters } from '@/lib/schema';
import { defaultToolFlow, type ToolFlow } from '@/lib/tool-access';

async function expireStaleRuns(tx: Tx, agent: Pick<typeof agents.$inferSelect, 'id' | 'name'>) {
  // Do not apply the execution deadline to awaiting_approval — that wait is governed by
  // action_intents.review_expires_at / expireStaleApprovals, not run.expiresAt.
  const stale = await tx
    .update(runs)
    .set({
      status: 'interrupted',
      finishedAt: new Date(),
      deferReason: budgetViolationMessage('run-deadline'),
    })
    .where(
      and(
        eq(runs.agentId, agent.id),
        inArray(runs.status, ['queued', 'running']),
        lt(runs.expiresAt, new Date()),
      ),
    )
    .returning({ id: runs.id, jobId: runs.jobId });
  const runIds = stale.map((row) => row.id);
  if (runIds.length) {
    const pending = await tx
      .select()
      .from(actionIntents)
      .where(and(inArray(actionIntents.runId, runIds), eq(actionIntents.reviewStatus, 'pending')));
    await recordApprovalReviews(tx, pending, {
      actor: 'system:run-expiry',
      agentName: agent.name,
      status: 'rejected',
      reason: 'Run reached its execution deadline before suspending for review.',
      now: new Date(),
    });
  }
  const jobIds = stale.map((row) => row.jobId).filter((id): id is string => !!id);
  if (jobIds.length) {
    await tx
      .update(jobs)
      .set({
        status: 'cancelled',
        finishedAt: new Date(),
        updatedAt: new Date(),
        claimExpiresAt: null,
        claimedBy: null,
      })
      .where(and(inArray(jobs.id, jobIds), inArray(jobs.status, ['pending', 'claimed'])));
  }
}

/**
 * Transactionally create a queued run and enqueue the durable worker job.
 * The worker owns inference; the web request only persists intent.
 */
export async function enqueueSimulation({
  actor,
  agentId,
  configurationId,
  input,
  toolFlow,
  recipients = [],
}: {
  actor: string;
  agentId: string;
  configurationId: string;
  input: string;
  toolFlow?: ToolFlow;
  recipients?: string[];
}) {
  // Worker callers have no principal; external callers need the operate scope.
  requirePrincipalScope('operate');
  const result = await db().transaction(async (tx) => {
    const agent = (await tx.select().from(agents).where(eq(agents.id, agentId)).for('update')).at(
      0,
    );
    if (!agent) return { error: 'Agent not found.' as const };
    if (!canEnqueueSimulation(agent.lifecycle)) {
      return {
        error:
          agent.lifecycle === 'paused'
            ? ('This agent is paused. Resume it before starting a simulation.' as const)
            : ('This agent is stopped. Change its lifecycle before starting a simulation.' as const),
      };
    }

    return admitRun(tx, agent, {
      actor,
      configurationId,
      input,
      recipients,
      toolFlow,
      origin: 'playground',
    });
  });

  if ('error' in result) {
    return 'notice' in result && result.notice
      ? { error: result.error, notice: result.notice }
      : { error: result.error };
  }
  return {
    message: 'Simulation queued. The worker will run it shortly.',
    runId: result.runId,
    jobId: result.jobId,
  };
}

/** Admit and enqueue a run while the caller holds the agent row lock. */
export async function admitRun(
  tx: Tx,
  agent: typeof agents.$inferSelect,
  {
    actor,
    configurationId,
    input,
    origin,
    toolFlow = defaultToolFlow(origin),
    introductionWork = false,
    recipients = [],
    channel,
    priority,
  }: {
    actor: string;
    configurationId: string;
    input: string;
    origin: typeof runs.$inferSelect.origin;
    introductionWork?: boolean;
    toolFlow?: ToolFlow;
    recipients?: string[];
    channel?: string;
    priority?: number;
  },
) {
  const adapter = channelForRun({ origin, channel });
  if (origin === 'channel' && !adapter) return { error: 'Channel is not registered.' };
  const agentId = agent.id;
  await expireStaleRuns(tx, agent);

  const budgets = parseBudgets(agent.budgets);
  const activeRows = await tx
    .select({
      id: runs.id,
      origin: runs.origin,
      status: runs.status,
      createdAt: runs.createdAt,
    })
    .from(runs)
    .where(
      and(
        eq(runs.agentId, agentId),
        inArray(runs.status, ['queued', 'running', 'awaiting_approval']),
      ),
    );
  const lane = laneForOrigin(origin);
  // Interactive (Playground) admissions ignore background discovery/email occupancy.
  if (!laneHasCapacity(activeRows, lane, budgets.maxConcurrentRuns)) {
    const busy =
      lane === 'interactive'
        ? activeRows.find((row) => laneForOrigin(row.origin) === 'interactive')
        : activeRows[0];
    return {
      error: budgetViolationMessage('concurrency'),
      notice: concurrencyBusyMessage(busy, {
        retryHint:
          lane === 'interactive'
            ? 'Keep your message and retry once that run finishes, or open History to watch it.'
            : 'Work was deferred and will retry when a slot opens.',
      }),
      waitForCapacity: true as const,
      budgetViolation: 'concurrency' as const,
      busyOrigin: busy?.origin ?? null,
      busyStatus: busy?.status ?? null,
    };
  }

  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;
  const counters = await tx.select().from(usageCounters).where(eq(usageCounters.agentId, agentId));
  const day = counters.find((row) => row.period === 'day' && row.periodStart === today);
  const month = counters.find((row) => row.period === 'month' && row.periodStart === monthStart);
  const snapshot: BudgetSnapshot = {
    budgets,
    day: {
      spendMicros: day?.spendMicros ?? BigInt(0),
      requests: day?.requests ?? 0,
      outboundActions: day?.outboundActions ?? 0,
    },
    month: {
      spendMicros: month?.spendMicros ?? BigInt(0),
      requests: month?.requests ?? 0,
      outboundActions: month?.outboundActions ?? 0,
    },
    activeRuns: activeRows.length,
  };
  const violation = checkRequestBudgets({ ...snapshot, activeRuns: 0 });
  if (violation && violation !== 'concurrency') {
    return { error: budgetViolationMessage(violation), budgetViolation: violation };
  }

  const config = (
    await tx
      .select()
      .from(configurations)
      .where(and(eq(configurations.id, configurationId), eq(configurations.agentId, agentId)))
  ).at(0);
  if (!config) {
    return {
      error: 'The configuration is unavailable. Refresh and try again.' as const,
    };
  }

  const deadlineMs = budgets.runDeadlineSeconds * 1000;
  const run = (
    await tx
      .insert(runs)
      .values({
        agentId,
        configurationId,
        input,
        origin,
        channel: adapter?.id,
        toolFlow,
        introductionWork,
        recipients,
        actor,
        status: 'queued',
        result: { steps: [], actions: [], error: null },
        expiresAt: new Date(Date.now() + deadlineMs),
      })
      .returning()
  ).at(0);
  if (!run) throw new Error('Run insert failed');

  const jobType = adapter?.run.jobType ?? SIMULATION_JOB_TYPE;
  const job = await enqueueJob(tx, {
    type: jobType,
    priority,
    payload: { runId: run.id, agentId, configurationId, actor },
    idempotencyKey: `${adapter?.run.jobType ?? 'simulation'}:${run.id}`,
    maxAttempts: 3,
  });

  await tx.update(runs).set({ jobId: job.id }).where(eq(runs.id, run.id));
  return { runId: run.id, jobId: job.id };
}
