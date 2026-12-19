import 'server-only';
import { and, desc, eq, notInArray } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db, type Tx } from '@/lib/db';
import { canEnqueueSimulation } from '@/lib/lifecycle';
import { adminChatThread } from '@/lib/runtime/admin-chat';
import { reviewableChatConfig } from '@/lib/runtime/chat-config-proposal';
import { admitRun } from '@/lib/runtime/run-admission';
import { isExpiredSimulationRun } from '@/lib/runtime/simulation-watch';
import { agents, configurations, runs } from '@/lib/schema';
import {
  lockConfiguration,
  saveNextConfiguration,
  validateModels,
} from '@/lib/server/workspace-mutations';

export async function getAdminChat(agentId: string, page: number) {
  const actor = await requireAdmin();
  const [agent] = await db()
    .select({
      name: agents.name,
      lifecycle: agents.lifecycle,
      currentVersion: configurations.version,
    })
    .from(agents)
    .innerJoin(configurations, eq(configurations.agentId, agents.id))
    .where(eq(agents.id, agentId))
    .orderBy(desc(configurations.version))
    .limit(1);
  if (!agent) return null;
  const size = 25;
  const rows = await db()
    .select({
      id: runs.id,
      question: runs.input,
      config: configurations.config,
      result: runs.result,
      status: runs.status,
      reason: runs.deferReason,
      version: configurations.version,
      expiresAt: runs.expiresAt,
    })
    .from(runs)
    .innerJoin(configurations, eq(configurations.id, runs.configurationId))
    .where(adminChatThread(agentId, actor))
    .orderBy(desc(runs.createdAt), desc(runs.id))
    .limit(size + 1)
    .offset((page - 1) * size);
  return {
    ...agent,
    hasOlder: rows.length > size,
    turns: rows
      .slice(0, size)
      .reverse()
      .map(({ result, config, expiresAt, status, reason, ...row }) => {
        const decision = result.steps.find((step) => step.stage === 'main')?.decision;
        const proposal =
          status === 'completed' ? reviewableChatConfig(config, decision?.configChanges) : null;
        const expired = isExpiredSimulationRun({ status, expiresAt });
        return {
          ...row,
          status: expired ? ('interrupted' as const) : status,
          answer:
            status === 'running' && !expired
              ? (decision?.answer ?? result.answerPreview)
              : decision?.answer,
          changes: proposal?.diff,
          review: result.configReview,
          error:
            result.error ??
            reason ??
            (expired ? 'The reply reached its deadline. Please ask again.' : null),
        };
      }),
  };
}

/** Only expose the answer to the administrator who owns this private turn. */
export async function getAdminReplyProgress(agentId: string, actor: string, turnId: string) {
  const [run] = await db()
    .select({
      status: runs.status,
      result: runs.result,
      reason: runs.deferReason,
      expiresAt: runs.expiresAt,
    })
    .from(runs)
    .where(and(adminChatThread(agentId, actor), eq(runs.id, turnId)));
  if (!run) return null;
  if (isExpiredSimulationRun(run))
    return { status: 'interrupted' as const, text: 'The reply reached its deadline.' };
  const answer = run.result.steps.find((step) => step.stage === 'main')?.decision.answer;
  if (run.status === 'completed') return { status: run.status, text: answer ?? '' };
  if (run.status === 'running')
    return { status: run.status, text: answer ?? run.result.answerPreview ?? '' };
  return { status: run.status, text: run.result.error ?? run.reason ?? '' };
}

export async function queueAdminQuestion(
  actor: string,
  agentId: string,
  question: string,
  lastTurn: string | null,
  runId?: string,
) {
  return db().transaction(async (tx) => {
    const [agent] = await tx.select().from(agents).where(eq(agents.id, agentId)).for('update');
    if (!agent) return { error: 'Agent unavailable.' };
    if (!canEnqueueSimulation(agent.lifecycle))
      return { error: 'Resume this agent in Access to continue chatting.' };
    if (runId) {
      const [source] = await tx
        .select({ id: runs.id })
        .from(runs)
        .where(
          and(
            eq(runs.id, runId),
            eq(runs.agentId, agentId),
            notInArray(runs.origin, ['admin_chat', 'replay']),
          ),
        );
      if (!source) return { error: 'This run is unavailable in this agent’s History.' };
    }
    const [latest] = await tx
      .select({ id: runs.id, status: runs.status, expiresAt: runs.expiresAt })
      .from(runs)
      .where(adminChatThread(agentId, actor))
      .orderBy(desc(runs.createdAt), desc(runs.id))
      .limit(1);
    if ((latest?.id ?? null) !== lastTurn)
      return { error: 'The conversation changed. Review the latest reply and send again.' };
    if (
      latest &&
      (latest.status === 'queued' || latest.status === 'running') &&
      latest.expiresAt > new Date()
    ) {
      return { error: 'Wait for the current reply before sending another message.' };
    }
    const [config] = await tx
      .select({ id: configurations.id })
      .from(configurations)
      .where(eq(configurations.agentId, agentId))
      .orderBy(desc(configurations.version))
      .limit(1);
    if (!config) return { error: 'This agent needs a saved configuration.' };
    return admitRun(tx, agent, {
      actor,
      configurationId: config.id,
      input: runId ? `Run ${runId}\n\n${question}` : question,
      origin: 'admin_chat',
    });
  });
}

export async function reviewChatProposal(
  actor: string,
  agentId: string,
  turnId: string,
  decision: 'approve' | 'dismiss',
) {
  const readTurn = (source: ReturnType<typeof db> | Tx) =>
    source
      .select({ result: runs.result, baseId: configurations.id, config: configurations.config })
      .from(runs)
      .innerJoin(
        configurations,
        and(eq(configurations.id, runs.configurationId), eq(configurations.agentId, agentId)),
      )
      .where(
        and(adminChatThread(agentId, actor), eq(runs.id, turnId), eq(runs.status, 'completed')),
      );
  // Check provider capabilities before taking the agent lock. The turn's configuration
  // is immutable and the transaction re-reads the approval state and current version.
  let modelError: string | undefined;
  if (decision === 'approve') {
    const [turn] = await readTurn(db());
    if (!turn) return { error: 'This proposal is unavailable.' };
    if (!turn.result.configReview) {
      const changes = turn.result.steps.find((step) => step.stage === 'main')?.decision
        .configChanges;
      const proposed = reviewableChatConfig(turn.config, changes);
      if (proposed) modelError = await validateModels(proposed.config, turn.config);
    }
  }
  return db().transaction(async (tx) => {
    const current = await lockConfiguration(tx, agentId);
    const [turn] = await readTurn(tx);
    if (!current || !turn) return { error: 'This proposal is unavailable.' };
    const previous = turn.result.configReview;
    if (previous)
      return {
        message:
          previous.status === 'applied'
            ? `Saved as configuration v${previous.version}.`
            : 'Proposal dismissed.',
      };
    const changes = turn.result.steps.find((step) => step.stage === 'main')?.decision.configChanges;
    const proposed = reviewableChatConfig(turn.config, changes);
    if (!proposed) return { error: 'This reply has no valid configuration changes.' };
    if (decision === 'approve') {
      if (current.id !== turn.baseId)
        return { error: 'The configuration has changed. Ask for an updated proposal.' };
      if (modelError) return { error: modelError };
      await saveNextConfiguration(tx, actor, current, proposed.config);
    }
    const version = current.version + 1;
    await tx
      .update(runs)
      .set({
        result: {
          ...turn.result,
          configReview:
            decision === 'approve' ? { status: 'applied', version } : { status: 'dismissed' },
        },
      })
      .where(eq(runs.id, turnId));
    return {
      message:
        decision === 'approve' ? `Saved as configuration v${version}.` : 'Proposal dismissed.',
    };
  });
}
