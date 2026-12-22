import { and, eq, inArray, ne, sql } from 'drizzle-orm';

import {
  type BudgetSnapshot,
  budgetViolationMessage,
  checkRequestBudgets,
  parseBudgets,
} from '@/lib/budgets';
import { db, type Tx } from '@/lib/db';
import { canEnqueueSimulation } from '@/lib/lifecycle';
import { enqueueJob } from '@/lib/queue/jobs';
import { channelAdapter, channelForRun } from '@/lib/runtime/channels/registry';
import { processSimulationRunForOrigin } from '@/lib/runtime/execute';
import { openRouterInference } from '@/lib/runtime/openrouter';
import { type SimulationJobClaim } from '@/lib/runtime/run/claim';
import type { ModelCall, SimulationResult } from '@/lib/runtime/simulation';
import { loadXReplyTarget } from '@/lib/runtime/x/reply';
import { snapshotReplyFeedback } from '@/lib/runtime/x/reply-feedback';
import { X_PROVIDER } from '@/lib/runtime/x/types';
import {
  agents,
  configurations,
  evaluationCases,
  type EvaluationCaseSource,
  evaluationComparisons,
  jobs,
  runs,
  usageCounters,
} from '@/lib/schema';
import { defaultToolFlow, type ToolFlow } from '@/lib/tool-access';

export const EVALUATION_REPLAY_JOB = 'evaluation.replay';

function emptyUsageBucket() {
  return { spendMicros: BigInt(0), requests: 0, outboundActions: 0 };
}

function evaluationClaim(claim?: SimulationJobClaim): SimulationJobClaim | undefined {
  if (!claim) return undefined;
  return { ...claim, jobType: claim.jobType ?? EVALUATION_REPLAY_JOB };
}

/** Prove this worker still owns the comparison job before mutating state or rotating tokens. */
async function assertEvaluationJobClaim(
  tx: Tx,
  claim: SimulationJobClaim | undefined,
  comparisonJobId: string | null,
): Promise<boolean> {
  if (!claim) return true;
  if (comparisonJobId && comparisonJobId !== claim.jobId) return false;
  const jobRow = (
    await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.id, claim.jobId),
          eq(jobs.type, claim.jobType ?? EVALUATION_REPLAY_JOB),
          eq(jobs.claimedBy, claim.workerId),
          eq(jobs.status, 'claimed'),
        ),
      )
      .for('update')
  ).at(0);
  return Boolean(jobRow);
}

/** Insert a replay-origin run without its own queue job — the comparison job owns execution. */
async function admitReplayRun(
  tx: Tx,
  agent: typeof agents.$inferSelect,
  {
    actor,
    configurationId,
    input,
    recipients,
    channel,
    toolFlow,
    introductionWork,
  }: {
    actor: string;
    configurationId: string;
    input: string;
    recipients: string[];
    channel?: string | null;
    toolFlow?: ToolFlow | null;
    introductionWork?: boolean;
  },
): Promise<{ runId: string } | { error: string }> {
  const budgets = parseBudgets(agent.budgets);
  const active = (
    await tx
      .select({ id: runs.id })
      .from(runs)
      .where(
        and(
          eq(runs.agentId, agent.id),
          inArray(runs.status, ['queued', 'running', 'awaiting_approval']),
        ),
      )
  ).length;
  if (active >= budgets.maxConcurrentRuns) {
    return { error: budgetViolationMessage('concurrency') };
  }

  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;
  const counters = await tx.select().from(usageCounters).where(eq(usageCounters.agentId, agent.id));
  const day = counters.find((row) => row.period === 'day' && row.periodStart === today);
  const month = counters.find((row) => row.period === 'month' && row.periodStart === monthStart);
  const snapshot: BudgetSnapshot = {
    budgets,
    day: day
      ? {
          spendMicros: day.spendMicros,
          requests: day.requests,
          outboundActions: day.outboundActions,
        }
      : emptyUsageBucket(),
    month: month
      ? {
          spendMicros: month.spendMicros,
          requests: month.requests,
          outboundActions: month.outboundActions,
        }
      : emptyUsageBucket(),
    activeRuns: active,
  };
  const violation = checkRequestBudgets({ ...snapshot, activeRuns: 0 });
  if (violation && violation !== 'concurrency') {
    return { error: budgetViolationMessage(violation) };
  }

  const config = (
    await tx
      .select()
      .from(configurations)
      .where(and(eq(configurations.id, configurationId), eq(configurations.agentId, agent.id)))
  ).at(0);
  if (!config) {
    return { error: 'The configuration is unavailable. Refresh and try again.' };
  }

  const deadlineMs = budgets.runDeadlineSeconds * 1000;
  const run = (
    await tx
      .insert(runs)
      .values({
        agentId: agent.id,
        configurationId,
        input,
        origin: 'replay',
        channel,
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
  if (!run) throw new Error('Replay run insert failed');
  return { runId: run.id };
}

export async function saveEvaluationCase(input: {
  actor: string;
  agentId: string;
  title: string;
  sourceKind: EvaluationCaseSource;
  fixtures?: SimulationResult['toolFixtures'];
  sourceRunId?: string | null;
  sourceEmailMessageId?: string | null;
  caseInput: string;
  recipients?: string[];
}): Promise<{ caseId: string } | { error: string }> {
  const title = input.title.trim();
  const caseInput = input.caseInput.trim();
  if (!title) return { error: 'Give this case a short title.' };
  const emailFromMessage = input.sourceKind === 'email' && Boolean(input.sourceEmailMessageId);
  if (!caseInput && !emailFromMessage && !input.sourceRunId) {
    return { error: 'The case needs a non-empty input snapshot.' };
  }

  return await db().transaction(async (tx) => {
    const agent = (await tx.select().from(agents).where(eq(agents.id, input.agentId))).at(0);
    if (!agent) return { error: 'Agent not found.' };

    let toolFixtures: NonNullable<SimulationResult['toolFixtures']> = [];
    let toolFlow: ToolFlow = input.sourceKind === 'playground' ? 'playground' : 'replies';
    let introductionWork = false;
    let sourceRunId = input.sourceRunId;
    let sourceKind = input.sourceKind;
    let sourceChannel = channelAdapter(sourceKind)?.id;
    let persistedInput = caseInput;
    let recipients = input.recipients ?? [];
    if (input.sourceRunId) {
      const [source] = await tx
        .select()
        .from(runs)
        .where(
          and(
            eq(runs.id, input.sourceRunId),
            eq(runs.agentId, input.agentId),
            ne(runs.origin, 'replay'),
          ),
        );
      if (!source) return { error: 'Run not found for this agent.' };
      toolFixtures = source.result.toolFixtures ?? [];
      toolFlow = source.toolFlow ?? defaultToolFlow(source.origin);
      introductionWork = source.introductionWork;
      sourceChannel = channelForRun(source)?.id;
      if (source.origin !== 'playground' && !sourceChannel) {
        return { error: 'The source channel is unavailable.' };
      }
      sourceKind = sourceChannel ? 'channel' : 'playground';
      persistedInput = source.input;
      recipients = source.recipients;
      // Older X discovery runs left recipients empty; bind the recorded author so
      // evaluation replay can judge consent without loading a live source target.
      if (!recipients.length && sourceChannel === X_PROVIDER) {
        const target = await loadXReplyTarget(tx, input.agentId, { runId: source.id });
        if (target) recipients = [target.recipient];
      }
    } else if (input.sourceEmailMessageId) {
      const snapshot = await channelAdapter(sourceKind)?.run.evaluationInput?.(
        tx,
        input.agentId,
        input.sourceEmailMessageId,
      );
      if (!snapshot) return { error: 'Inbound email message not found for this agent.' };
      persistedInput = snapshot.input;
      if (snapshot.runId) {
        const [source] = await tx
          .select()
          .from(runs)
          .where(and(eq(runs.id, snapshot.runId), eq(runs.agentId, input.agentId)));
        if (source) {
          sourceRunId = source.id;
          toolFixtures = source.result.toolFixtures ?? [];
          toolFlow = source.toolFlow ?? defaultToolFlow(source.origin);
          introductionWork = source.introductionWork;
        }
      }
    } else if (sourceKind === 'channel') {
      return { error: 'Select an originating run.' };
    }

    const row = (
      await tx
        .insert(evaluationCases)
        .values({
          agentId: input.agentId,
          title,
          sourceKind,
          sourceChannel,
          toolFixtures: [...(input.fixtures ?? []), ...toolFixtures].slice(0, 20),
          toolFlow,
          introductionWork,
          sourceRunId: sourceRunId ?? null,
          sourceEmailMessageId: input.sourceEmailMessageId ?? null,
          input: persistedInput,
          recipients,
          actor: input.actor,
        })
        .returning({ id: evaluationCases.id })
    ).at(0);
    if (!row) throw new Error('Failed to save evaluation case');
    return { caseId: row.id };
  });
}

export async function startEvaluationComparison(input: {
  actor: string;
  agentId: string;
  caseId: string;
  leftConfigurationId: string;
  leftTag?: string;
  rightConfigurationId: string;
  rightTag?: string;
}): Promise<{ comparisonId: string; jobId: string } | { error: string }> {
  if (input.leftConfigurationId === input.rightConfigurationId) {
    return { error: 'Choose two different configuration versions to compare.' };
  }

  return await db().transaction(async (tx) => {
    const agent = (
      await tx.select().from(agents).where(eq(agents.id, input.agentId)).for('update')
    ).at(0);
    if (!agent) return { error: 'Agent not found.' };
    if (!canEnqueueSimulation(agent.lifecycle)) {
      return {
        error:
          agent.lifecycle === 'paused'
            ? 'This agent is paused. Resume it before starting a comparison.'
            : 'This agent is stopped. Change its lifecycle before starting a comparison.',
      };
    }

    const evaluationCase = (
      await tx
        .select()
        .from(evaluationCases)
        .where(
          and(eq(evaluationCases.id, input.caseId), eq(evaluationCases.agentId, input.agentId)),
        )
    ).at(0);
    if (!evaluationCase) return { error: 'Evaluation case not found.' };

    for (const configurationId of [input.leftConfigurationId, input.rightConfigurationId]) {
      const config = (
        await tx
          .select({ id: configurations.id })
          .from(configurations)
          .where(
            and(eq(configurations.id, configurationId), eq(configurations.agentId, input.agentId)),
          )
      ).at(0);
      if (!config) return { error: 'One of the selected configurations is unavailable.' };
    }

    const comparison = (
      await tx
        .insert(evaluationComparisons)
        .values({
          agentId: input.agentId,
          caseId: input.caseId,
          leftConfigurationId: input.leftConfigurationId,
          leftTag: input.leftTag,
          rightConfigurationId: input.rightConfigurationId,
          rightTag: input.rightTag,
          actor: input.actor,
          status: 'queued',
        })
        .returning()
    ).at(0);
    if (!comparison) throw new Error('Failed to create comparison');

    const job = await enqueueJob(tx, {
      type: EVALUATION_REPLAY_JOB,
      payload: {
        comparisonId: comparison.id,
        agentId: input.agentId,
        actor: input.actor,
      },
      idempotencyKey: `evaluation.replay:${comparison.id}`,
      maxAttempts: 3,
    });

    await tx
      .update(evaluationComparisons)
      .set({ jobId: job.id })
      .where(eq(evaluationComparisons.id, comparison.id));

    return { comparisonId: comparison.id, jobId: job.id };
  });
}

async function runReplaySide(
  comparisonId: string,
  side: 'left' | 'right',
  configurationId: string,
  inference: (key: string) => ModelCall,
  signal?: AbortSignal,
  claim?: SimulationJobClaim,
): Promise<{ runId: string } | { error: string } | { skipped: true }> {
  const ownedClaim = evaluationClaim(claim);
  const admitted = await db().transaction(async (tx) => {
    // Lock order matches lifecycle cancellation: agent → job → comparison (→ run).
    const peek = (
      await tx
        .select()
        .from(evaluationComparisons)
        .where(eq(evaluationComparisons.id, comparisonId))
    ).at(0);
    if (!peek) return { error: 'Comparison not found.' as const };

    const agent = (
      await tx.select().from(agents).where(eq(agents.id, peek.agentId)).for('update')
    ).at(0);
    if (!agent) return { error: 'Agent not found.' as const };
    if (!canEnqueueSimulation(agent.lifecycle)) {
      return { error: `Agent lifecycle ${agent.lifecycle} cannot run replay.` as const };
    }
    if (!(await assertEvaluationJobClaim(tx, ownedClaim, peek.jobId))) {
      return { skipped: true as const };
    }

    const comparison = (
      await tx
        .select()
        .from(evaluationComparisons)
        .where(eq(evaluationComparisons.id, comparisonId))
        .for('update')
    ).at(0);
    if (!comparison) return { error: 'Comparison not found.' as const };
    // Job row already locked above — only re-check linkage under the comparison lock.
    if (ownedClaim && comparison.jobId && comparison.jobId !== ownedClaim.jobId) {
      return { skipped: true as const };
    }
    if (comparison.status === 'completed' || comparison.status === 'failed') {
      return { skipped: true as const };
    }

    const evaluationCase = (
      await tx.select().from(evaluationCases).where(eq(evaluationCases.id, comparison.caseId))
    ).at(0);
    if (!evaluationCase) return { error: 'Evaluation case not found.' as const };

    const channelId = evaluationCase.sourceChannel ?? channelAdapter(evaluationCase.sourceKind)?.id;
    const adapter = channelAdapter(channelId);
    if (channelId && !adapter) return { error: 'The source channel is unavailable.' as const };
    const recallQuery = adapter?.run.recallQuery?.(evaluationCase.input) ?? evaluationCase.input;
    const xReplyFeedback =
      channelId === X_PROVIDER
        ? (comparison.xReplyFeedbackSnapshot ??
          (await snapshotReplyFeedback(tx, agent.id, recallQuery)))
        : undefined;
    if (xReplyFeedback && !comparison.xReplyFeedbackSnapshot) {
      await tx
        .update(evaluationComparisons)
        .set({ xReplyFeedbackSnapshot: xReplyFeedback })
        .where(eq(evaluationComparisons.id, comparison.id));
    }
    const existingRunId = side === 'left' ? comparison.leftRunId : comparison.rightRunId;
    if (existingRunId) {
      const existing = (
        await tx.select().from(runs).where(eq(runs.id, existingRunId)).for('update')
      ).at(0);
      if (existing?.origin === 'replay' && existing.configurationId === configurationId) {
        if (existing.status === 'completed') {
          return { runId: existing.id, skipProcess: true as const };
        }
        // Resume the same run so checkpoints and paid-step burns stay effective across retries.
        if (existing.status === 'failed' || existing.status === 'interrupted') {
          await tx
            .update(runs)
            .set({
              status: 'queued',
              finishedAt: null,
              deferReason: null,
              result: {
                ...existing.result,
                error: null,
              },
            })
            .where(eq(runs.id, existing.id));
        }
        return {
          runId: existing.id,
          channel: adapter?.id,
          recallQuery,
          xReplyFeedback,
          fixtures: evaluationCase.toolFixtures,
          skipProcess: false as const,
        };
      }
    }

    const result = await admitReplayRun(tx, agent, {
      actor: comparison.actor,
      configurationId,
      input: evaluationCase.input,
      recipients: evaluationCase.recipients,
      toolFlow: evaluationCase.toolFlow,
      introductionWork: evaluationCase.introductionWork,
      channel: adapter?.id,
    });
    if ('error' in result) return result;

    await tx
      .update(evaluationComparisons)
      .set(side === 'left' ? { leftRunId: result.runId } : { rightRunId: result.runId })
      .where(eq(evaluationComparisons.id, comparisonId));

    return {
      ...result,
      channel: adapter?.id,
      recallQuery,
      xReplyFeedback,
      fixtures: evaluationCase.toolFixtures,
      skipProcess: false as const,
    };
  });

  if ('error' in admitted) return admitted;
  if ('skipped' in admitted) return admitted;
  if (!admitted.skipProcess) {
    await processSimulationRunForOrigin(admitted.runId, 'replay', inference, signal, ownedClaim, {
      channel: admitted.channel,
      recallQuery: admitted.recallQuery,
      xReplyFeedback: admitted.xReplyFeedback,
      fixtures: admitted.fixtures,
    });
  }
  return { runId: admitted.runId };
}

/**
 * Worker entry: replay the saved case input against both configuration versions
 * sequentially through the shared simulation runtime (origin=replay).
 */
export async function processEvaluationReplayJob(
  payload: Record<string, unknown>,
  inference: (key: string) => ModelCall = openRouterInference,
  signal?: AbortSignal,
  claim?: SimulationJobClaim,
) {
  const comparisonId = typeof payload.comparisonId === 'string' ? payload.comparisonId : null;
  if (!comparisonId) throw new Error('evaluation.replay payload missing comparisonId');
  const ownedClaim = evaluationClaim(claim);

  const comparison = await db().transaction(async (tx) => {
    // Lock order matches lifecycle cancellation: agent → job → comparison.
    const peek = (
      await tx
        .select()
        .from(evaluationComparisons)
        .where(eq(evaluationComparisons.id, comparisonId))
    ).at(0);
    if (!peek) return null;
    if (peek.status === 'completed' || peek.status === 'failed') {
      return { ...peek, skip: true as const };
    }

    const agent = (
      await tx.select().from(agents).where(eq(agents.id, peek.agentId)).for('update')
    ).at(0);
    if (!agent) return null;
    if (!(await assertEvaluationJobClaim(tx, ownedClaim, peek.jobId))) {
      return { ...peek, skip: true as const };
    }

    const row = (
      await tx
        .select()
        .from(evaluationComparisons)
        .where(eq(evaluationComparisons.id, comparisonId))
        .for('update')
    ).at(0);
    if (!row) return null;
    if (row.status === 'completed' || row.status === 'failed') {
      return { ...row, skip: true as const };
    }
    await tx
      .update(evaluationComparisons)
      .set({ status: 'running', error: null })
      .where(eq(evaluationComparisons.id, comparisonId));
    return { ...row, skip: false as const };
  });
  if (!comparison || comparison.skip) return;

  try {
    const left = await runReplaySide(
      comparisonId,
      'left',
      comparison.leftConfigurationId,
      inference,
      signal,
      ownedClaim,
    );
    if ('skipped' in left) return;
    if ('error' in left) throw new Error(left.error);

    const right = await runReplaySide(
      comparisonId,
      'right',
      comparison.rightConfigurationId,
      inference,
      signal,
      ownedClaim,
    );
    if ('skipped' in right) return;
    if ('error' in right) throw new Error(right.error);

    const completed = await db().transaction(async (tx) => {
      await tx.select().from(agents).where(eq(agents.id, comparison.agentId)).for('update');
      if (!(await assertEvaluationJobClaim(tx, ownedClaim, comparison.jobId))) return false;
      await tx
        .select()
        .from(evaluationComparisons)
        .where(eq(evaluationComparisons.id, comparisonId))
        .for('update');
      await tx
        .update(evaluationComparisons)
        .set({
          status: 'completed',
          memorySnapshot: null,
          xReplyFeedbackSnapshot: null,
          finishedAt: new Date(),
          error: null,
          leftRunId: left.runId,
          rightRunId: right.runId,
        })
        .where(eq(evaluationComparisons.id, comparisonId));
      return true;
    });
    if (!completed) return;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Comparison failed.';
    await db().transaction(async (tx) => {
      await tx.select().from(agents).where(eq(agents.id, comparison.agentId)).for('update');
      if (!(await assertEvaluationJobClaim(tx, ownedClaim, comparison.jobId))) return;
      await tx
        .select()
        .from(evaluationComparisons)
        .where(eq(evaluationComparisons.id, comparisonId))
        .for('update');
      // Keep status running so a still-owned job retry can re-enter; terminal failed is
      // reserved for lifecycle cancel and exhausted finalize (skipped above).
      await tx
        .update(evaluationComparisons)
        .set({
          error: message.slice(0, 500),
        })
        .where(eq(evaluationComparisons.id, comparisonId));
    });
    throw error;
  }
}

/**
 * When lifecycle pause/stop cancels evaluation.replay jobs, mark the linked comparisons
 * (and any admitted side runs) failed so the UI stops refreshing and concurrency frees.
 */
export async function finalizeCancelledEvaluationComparisons(
  tx: Tx,
  cancelledJobIds: string[],
  reason: string,
) {
  if (!cancelledJobIds.length) return;
  const inspectable = reason.trim().slice(0, 500) || 'Comparison cancelled.';
  const open = await tx
    .select({
      id: evaluationComparisons.id,
      leftRunId: evaluationComparisons.leftRunId,
      rightRunId: evaluationComparisons.rightRunId,
    })
    .from(evaluationComparisons)
    .where(
      and(
        inArray(evaluationComparisons.jobId, cancelledJobIds),
        inArray(evaluationComparisons.status, ['queued', 'running']),
      ),
    );
  if (!open.length) return;

  await tx
    .update(evaluationComparisons)
    .set({
      status: 'failed',
      memorySnapshot: null,
      xReplyFeedbackSnapshot: null,
      finishedAt: new Date(),
      error: inspectable,
    })
    .where(
      inArray(
        evaluationComparisons.id,
        open.map((row) => row.id),
      ),
    );

  const sideRunIds = open.flatMap((row) =>
    [row.leftRunId, row.rightRunId].filter((runId): runId is string => Boolean(runId)),
  );
  if (sideRunIds.length === 0) return;
  await tx
    .update(runs)
    .set({
      status: 'failed',
      finishedAt: new Date(),
      deferReason: inspectable,
      result: sql`jsonb_set(coalesce(${runs.result}, '{"steps":[],"actions":[],"error":null}'::jsonb), '{error}', to_jsonb(${inspectable}::text))`,
    })
    .where(and(inArray(runs.id, sideRunIds), inArray(runs.status, ['queued', 'running'])));
}

export async function finalizeExhaustedEvaluationReplayJob(
  payload: Record<string, unknown>,
  reason: string,
) {
  const comparisonId = typeof payload.comparisonId === 'string' ? payload.comparisonId : null;
  if (!comparisonId) return;
  const detail = reason.trim().slice(0, 200);
  const inspectable = detail
    ? `Job retries exhausted (${detail}).`
    : 'Job retries exhausted after infrastructure failures.';

  await db().transaction(async (tx) => {
    // Lock order matches lifecycle cancellation: agent → job → comparison.
    const peek = (
      await tx
        .select()
        .from(evaluationComparisons)
        .where(eq(evaluationComparisons.id, comparisonId))
    ).at(0);
    if (!peek) return;
    if (peek.status !== 'queued' && peek.status !== 'running') return;

    await tx.select().from(agents).where(eq(agents.id, peek.agentId)).for('update');
    if (peek.jobId) {
      await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, peek.jobId)).for('update');
    }

    const comparison = (
      await tx
        .select()
        .from(evaluationComparisons)
        .where(eq(evaluationComparisons.id, comparisonId))
        .for('update')
    ).at(0);
    if (!comparison) return;
    if (comparison.status !== 'queued' && comparison.status !== 'running') return;

    await tx
      .update(evaluationComparisons)
      .set({
        status: 'failed',
        memorySnapshot: null,
        xReplyFeedbackSnapshot: null,
        finishedAt: new Date(),
        error: inspectable,
      })
      .where(eq(evaluationComparisons.id, comparisonId));

    // Replay sides have no jobId, so orphan reconciliation cannot clear them — finalize here.
    const sideRunIds = [comparison.leftRunId, comparison.rightRunId].filter(
      (runId): runId is string => Boolean(runId),
    );
    if (sideRunIds.length > 0) {
      await tx
        .update(runs)
        .set({
          status: 'failed',
          finishedAt: new Date(),
          deferReason: inspectable,
          result: sql`jsonb_set(coalesce(${runs.result}, '{"steps":[],"actions":[],"error":null}'::jsonb), '{error}', to_jsonb(${inspectable}::text))`,
        })
        .where(and(inArray(runs.id, sideRunIds), inArray(runs.status, ['queued', 'running'])));
    }
  });
}

/**
 * Durable reconcile for dead evaluation.replay jobs whose onDeadLetter callback failed
 * (or never ran). Replay side runs have no jobId, so simulation orphan reconcile cannot
 * free their concurrency — finalize open comparisons (and linked side runs) here.
 */
export async function reconcileDeadEvaluationReplayJobs() {
  const orphaned = await db()
    .select({
      comparisonId: evaluationComparisons.id,
      lastError: jobs.lastError,
    })
    .from(evaluationComparisons)
    .innerJoin(jobs, eq(evaluationComparisons.jobId, jobs.id))
    .where(
      and(
        eq(jobs.type, EVALUATION_REPLAY_JOB),
        eq(jobs.status, 'dead'),
        inArray(evaluationComparisons.status, ['queued', 'running']),
      ),
    );

  for (const row of orphaned) {
    await finalizeExhaustedEvaluationReplayJob(
      { comparisonId: row.comparisonId },
      row.lastError?.trim() ?? 'reconciled after dead-letter callback failure',
    );
  }
}
