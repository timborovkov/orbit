import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { BudgetError, isBudgetError, parseBudgets } from '@/lib/budgets';
import { db, type Tx } from '@/lib/db';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { authorizeAction, loadPolicyContext, reserveRequestQuota } from '@/lib/policy/gateway';
import type { JobRecord } from '@/lib/queue/types';
import { isWebTool } from '@/lib/research';
import { agentTimeZone } from '@/lib/runtime/agent-clock';
import { xDmChannel } from '@/lib/runtime/channels/x-dm';
import { configSchema } from '@/lib/runtime/config';
import { commitmentTools } from '@/lib/runtime/follow-ups/tools';
import { hasSearchableMemory } from '@/lib/runtime/memory/recall';
import { type ModelCallRecord, resolveModelProfile } from '@/lib/runtime/model-profiles';
import { openRouterInference, settleRateLimit } from '@/lib/runtime/openrouter';
import { resolveOpenRouterApiKey } from '@/lib/runtime/openrouter-key';
import { enqueueOutbound } from '@/lib/runtime/outbound/dispatch';
import { prepareRunTools } from '@/lib/runtime/resources';
import { bindRoutineResponse, routineResponseStatus } from '@/lib/runtime/routines/responses';
import { X_DM_ROUTINE } from '@/lib/runtime/routines/settings';
import type { ModelCall, SimulationResult } from '@/lib/runtime/simulation';
import { availableStageTools } from '@/lib/runtime/tool-availability';
import { agentLookupTools } from '@/lib/runtime/tools/agent-lookups';
import { DM_ACTION, dmBody, dmReady, dmReplyPrompt, replyText } from '@/lib/runtime/x/dm/input';
import { lockXWork } from '@/lib/runtime/x/work';
import { actionIntents, configurations, credentials, runs } from '@/lib/schema';
import { isTregOperation } from '@/lib/treg';

async function loadTrigger(tx: Tx, job: JobRecord) {
  const work = await lockXWork(tx, job);
  if (!work) return;
  const { connection: c, agent } = work;
  const id = z.uuid().parse(job.payload.messageId);
  const [message] = await tx.execute<{
    id: string;
    thread_id: string;
    conversation_id: string;
    peer_id: string;
    event_id: string;
    opted_out_event_id: string | null;
    occurred_at: string;
    body: string;
    status: string;
    review_required: boolean;
    draft: string | null;
    evaluation_configuration_id: string | null;
  }>(sql`
    SELECT m.*,t.conversation_id,t.peer_id,t.opted_out_event_id FROM x_dm_messages m
    JOIN x_dm_threads t ON t.id=m.thread_id
    WHERE m.agent_id=${agent.id} AND m.account_id=${c.userId} AND m.connection_id=${c.connectionId}
      AND m.id=${id} AND m.sender_id=t.peer_id AND m.status IN ('Queued for evaluation','Evaluating','Evaluated')`);
  if (!message) return;
  if (
    (await routineResponseStatus(tx, {
      agentId: agent.id,
      routineId: X_DM_ROUTINE,
      sourceId: id,
    })) ||
    !c.dmEnabledAt ||
    !c.dmRepliesSince ||
    c.revokedAt ||
    !dmReady(c.oauthScopes) ||
    message.opted_out_event_id ||
    Date.parse(message.occurred_at) < c.dmRepliesSince.getTime() ||
    !canAcceptBackgroundWork(agent.lifecycle) ||
    !agent.enabledTools.includes(DM_ACTION)
  ) {
    await tx.execute(sql`UPDATE x_dm_messages SET status='No action' WHERE id=${id}`);
    return;
  }
  return { ...work, message };
}

export async function processDmEvaluation(
  job: JobRecord,
  signal: AbortSignal,
  fixture?: ModelCall,
) {
  const input = await db().transaction(async (tx) => {
    const work = await loadTrigger(tx, job);
    if (!work) return;
    const { agent, message } = work;
    if (message.status === 'Evaluating') {
      await tx.execute(
        sql`UPDATE x_dm_messages SET status='Evaluation unconfirmed' WHERE id=${message.id}`,
      );
      await tx
        .update(runs)
        .set({
          status: 'interrupted',
          finishedAt: new Date(),
          executionToken: null,
        })
        .where(
          and(eq(runs.id, message.id), eq(runs.agentId, agent.id), eq(runs.status, 'running')),
        );
      return;
    }
    if (message.status === 'Evaluated') {
      await finishDmDecision(tx, work);
      return;
    }
    const configurationId = message.evaluation_configuration_id ?? work.configurationId;
    if (!message.evaluation_configuration_id) {
      await tx.execute(sql`UPDATE x_dm_messages SET evaluation_configuration_id=${configurationId}
        WHERE id=${message.id}`);
    }
    const [[config], [credential], history] = await Promise.all([
      tx
        .select()
        .from(configurations)
        .where(and(eq(configurations.id, configurationId), eq(configurations.agentId, agent.id))),
      tx.select().from(credentials).where(eq(credentials.agentId, agent.id)),
      tx.execute<{ speaker: string; text: string }>(sql`
      SELECT CASE WHEN sender_id=account_id THEN 'account' ELSE 'peer' END AS speaker,left(body,1000) AS text
      FROM x_dm_messages WHERE thread_id=${message.thread_id} AND agent_id=${agent.id}
        AND (occurred_at,event_id::numeric)<(${message.occurred_at}::timestamptz,${message.event_id}::numeric)
      ORDER BY occurred_at DESC,event_id::numeric DESC LIMIT 6`),
    ]);
    return {
      intro: Boolean(
        (
          await tx.execute(sql`select 1 from x_dm_messages m join simulation_runs r on r.id=m.id and r.agent_id=m.agent_id
        where m.thread_id=${message.thread_id} and m.agent_id=${agent.id} and (r.introduction_work or r.tool_flow='introductions') order by m.occurred_at desc limit 1`)
        )[0],
      ),
      config: configSchema.parse(config.config),
      configurationId: config.id,
      agent,
      agentId: agent.id,
      credential: credential?.encryptedKey,
      messageId: message.id,
      input: JSON.stringify({ history: [...history].reverse(), incoming: message.body }),
    };
  });
  if (!input) return;
  const key = fixture ? null : resolveOpenRouterApiKey(input.agentId, input.credential).apiKey;
  if (!fixture && !key) throw new Error('DM evaluation needs an OpenRouter credential.');
  const call = fixture ?? openRouterInference(key!);
  const [stage] = xDmChannel.run.stages;
  const profile = resolveModelProfile(input.config.models, stage, xDmChannel.id);
  const budgets = parseBudgets(input.agent.budgets);
  const bounded = AbortSignal.any([
    signal,
    AbortSignal.timeout(Math.min(60, budgets.runDeadlineSeconds) * 1000),
  ]);
  const actor = 'system:x-dm';
  const token = crypto.randomUUID();
  const runId = input.messageId;
  const policy = await loadPolicyContext(input.agentId, actor);
  if (!policy) return;
  Object.assign(policy, {
    runId,
    runOrigin: 'channel',
    runChannel: 'x_dm',
    toolContext: { channel: 'x_dm', flow: 'replies', introductionWork: input.intro },
  });
  const resources = await prepareRunTools({
    agentId: input.agentId,
    policy,
    executionToken: token,
    signal: bounded,
    maxToolSteps: budgets.maxToolStepsPerRun,
  });
  const result: SimulationResult = {
    steps: [],
    actions: [],
    error: null,
    toolCalls: resources.toolCalls,
  };
  let started = false;
  try {
    const scope = {
      runId,
      agentId: input.agentId,
      actor,
      executionToken: token,
      workspaceReview: false,
      replay: false,
    };
    const tools = availableStageTools(
      policy,
      resources.mcpConnections,
      'main',
      {
        ...resources.tools,
        ...commitmentTools({
          policy,
          executionToken: token,
          gate: resources.toolSteps,
          calls: resources.toolCalls,
          signal: bounded,
        }),
        ...agentLookupTools({
          run: scope,
          policy,
          result,
          resources,
          signal: bounded,
          web: policy.enabledTools.filter(isWebTool),
          treg: policy.enabledTools.filter(isTregOperation),
          seeds: input.agent.webResearchSeeds,
          knowledge: policy.enabledTools.includes('knowledge.search'),
          memory: await hasSearchableMemory(scope),
          history: true,
        }),
      },
      { result, gate: resources.toolSteps },
    );
    const hasTools = Object.keys(tools).length > 0;
    const providerCalls = hasTools ? budgets.maxToolStepsPerRun + 1 : 1;
    const quote = await call.quote?.(profile.modelId, bounded, { requireTools: hasTools, profile });
    const settle = await reserveRequestQuota(
      input.agentId,
      quote && quote.upperBoundMicros * providerCalls,
      {
        providerCalls,
        signal: bounded,
        requiredTool: DM_ACTION,
        beforeReserve: async (tx) => {
          const work = await loadTrigger(tx, job);
          if (work?.message.status !== 'Queued for evaluation')
            throw new Error('DM evaluation is no longer pending.');
          const [active] = await tx.execute<{
            count: number;
          }>(sql`SELECT count(*)::int AS count FROM simulation_runs
        WHERE agent_id=${input.agentId} AND (status='awaiting_approval' OR (status IN ('running','queued') AND expires_at>now()))`);
          if ((active?.count ?? 0) >= budgets.maxConcurrentRuns)
            throw new BudgetError('concurrency');
          await tx.insert(runs).values({
            id: runId,
            agentId: input.agentId,
            configurationId: input.configurationId,
            actor,
            input: input.input,
            toolFlow: 'replies',
            introductionWork: input.intro,
            origin: 'channel',
            channel: 'x_dm',
            jobId: job.id,
            status: 'running',
            executionToken: token,
            result: { steps: [], actions: [], error: null },
            expiresAt: new Date(Date.now() + Math.min(60, budgets.runDeadlineSeconds) * 1000),
          });
          await bindRoutineResponse(
            tx,
            { agentId: input.agentId, routineId: X_DM_ROUTINE, sourceId: runId },
            runId,
          );
          await tx.execute(sql`UPDATE x_dm_messages SET status='Evaluating',
        review_required=review_required OR ${work.agent.lifecycle === 'shadow' || work.connection.dmReplyMode !== 'automatic'}
        WHERE id=${input.messageId}`);
        },
      },
    );
    started = true;
    const callRecords: ModelCallRecord[] = [];
    result.modelCalls = callRecords;
    const recordCall = async (stepNumber: number) => {
      bounded.throwIfAborted();
      const generation = stepNumber + 1;
      if (generation !== callRecords.length + 1 || generation > providerCalls) {
        throw new BudgetError('cancelled');
      }
      const record = {
        channel: xDmChannel.id,
        configurationId: input.configurationId,
        stage,
        generation,
        profile,
      };
      await db().transaction(async (tx) => {
        if ((await loadTrigger(tx, job))?.message.status !== 'Evaluating') {
          throw new BudgetError('cancelled');
        }
        const [owned] = await tx
          .update(runs)
          .set({
            result: sql`jsonb_set(${runs.result}, '{modelCalls}', ${JSON.stringify([...callRecords, record])}::jsonb)`,
          })
          .where(
            and(
              eq(runs.id, runId),
              eq(runs.status, 'running'),
              eq(runs.executionToken, token),
              sql`${runs.expiresAt} > now()`,
            ),
          )
          .returning({ id: runs.id });
        if (!owned) throw new BudgetError('cancelled');
      });
      callRecords.push(record);
    };
    const response = await checkpointDmResponse(
      async (request) => {
        const reply = await call(request).catch((error: unknown) => settleRateLimit(error, settle));
        if (!callRecords.length) await recordCall(0);
        return reply;
      },
      {
        model: profile.modelId,
        profile,
        beforeProviderCall: recordCall,
        quote,
        signal: bounded,
        stage,
        tools,
        maxToolSteps: budgets.maxToolStepsPerRun,
        actionTypes: [DM_ACTION],
        timeZone: agentTimeZone(input.config),
        system: dmReplyPrompt(input.config) + resources.skillsForStage('main'),
        input: input.input,
      },
      settle,
      input.agentId,
      input.messageId,
    );
    result.steps.push({ ...response, stage, model: profile.modelId });
    await db().transaction(async (tx) => {
      await tx
        .update(runs)
        .set({ result, status: 'completed', finishedAt: new Date(), executionToken: null })
        .where(and(eq(runs.id, runId), eq(runs.executionToken, token)));
      const work = await loadTrigger(tx, job);
      if (work?.message.status === 'Evaluated') await finishDmDecision(tx, work);
    });
  } catch (error) {
    if (!started && isBudgetError(error) && error.kind === 'concurrency')
      return { deferUntil: new Date(Date.now() + 30_000) };
    if (started)
      await db()
        .update(runs)
        .set({
          result: { ...result, error: 'DM evaluation did not complete.' },
          status: 'failed',
          finishedAt: new Date(),
          executionToken: null,
        })
        .where(and(eq(runs.id, runId), eq(runs.executionToken, token)));
    throw error;
  } finally {
    await resources.close();
  }
}
async function checkpointDmResponse(
  call: ModelCall,
  request: Parameters<ModelCall>[0],
  settle: Awaited<ReturnType<typeof reserveRequestQuota>>,
  agentId: string,
  messageId: string,
) {
  const response = await call(request).catch(() => {
    throw new Error('DM evaluation failed.');
  });
  const candidate =
    response.decision.relevant &&
    response.decision.actions.find((action) => action.type === DM_ACTION);
  const draft = candidate && dmBody.safeParse(candidate.draft).data;
  // Checkpoint the provider response before accounting or authorization. A reclaimed job
  // may finish a saved decision, but never repeats an ambiguous paid request.
  await db().execute(sql`UPDATE x_dm_messages SET
    draft=${draft ? replyText(draft) : null},status=${draft ? 'Evaluated' : 'No action'}
    WHERE id=${messageId} AND agent_id=${agentId} AND status='Evaluating'`);
  await settle(
    response.costMicros ??
      (request.quote && response.providerCalls
        ? request.quote.upperBoundMicros * response.providerCalls
        : Number(settle.reservedMicros ?? 0)),
    response.providerCalls ?? 1,
  );
  return response;
}

async function finishDmDecision(
  tx: Tx,
  work: NonNullable<Awaited<ReturnType<typeof loadTrigger>>>,
) {
  const { connection: c, message: m } = work;
  const actor = 'system:x-dm';
  const [run] = await tx
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.agentId, c.agentId), eq(runs.id, m.id)));
  const ctx = await loadPolicyContext(c.agentId, actor, run?.id ?? null, tx);
  if (!ctx) return;
  const result = await authorizeAction(
    ctx,
    {
      type: DM_ACTION,
      toolTargetRunId: run?.id,
      idempotencyKey: DM_ACTION + ':' + m.id,
      recipients: ['x:' + m.peer_id],
      requiresReview:
        m.review_required ||
        !c.dmAutomaticSince ||
        Date.parse(m.occurred_at) < c.dmAutomaticSince.getTime(),
      payload: {
        accountId: c.userId,
        connectionId: c.connectionId,
        conversationId: m.conversation_id,
        messageId: m.id,
        eventId: m.event_id,
        threadId: m.thread_id,
      },
    },
    tx,
  );
  await tx.execute(
    sql`UPDATE x_dm_messages SET intent_id=${result.intentId},status=${result.decision === 'deny' ? 'Blocked' : 'Draft'} WHERE id=${m.id}`,
  );
  if (result.decision === 'allow') {
    const [intent] = await tx
      .select()
      .from(actionIntents)
      .where(eq(actionIntents.id, result.intentId));
    await enqueueOutbound(tx, intent, actor);
  }
}
