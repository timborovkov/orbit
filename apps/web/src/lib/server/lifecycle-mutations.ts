import 'server-only';

import { randomUUID } from 'node:crypto';

import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import { type AgentBudgets, budgetDefaults, budgetsSchema, parseBudgets } from '@/lib/budgets';
import { type Db, db, type Tx } from '@/lib/db';
import {
  canAcceptBackgroundWork,
  lifecycleLabels,
  lifecycleSchema,
  type LifecycleState,
  shouldCancelPendingJobs,
} from '@/lib/lifecycle';
import { cancelWorkForLifecycle } from '@/lib/lifecycle-work';
import { requirePrincipalScope } from '@/lib/principal';
import { activeConfiguration, activeConfigurationId } from '@/lib/runtime/active-configuration';
import { scheduleChannelWork } from '@/lib/runtime/channels/registry';
import { configSchema } from '@/lib/runtime/config';
import { startMission, tellMission } from '@/lib/runtime/sessions/mission';
import { wakeAfterError } from '@/lib/runtime/sessions/store';
import {
  agents,
  agentSessions,
  type ApprovalSettings,
  audit,
  configurations,
  evaluationComparisons,
  sessionEntries,
  sessionToolCalls,
} from '@/lib/schema';
import { releaseDraftHold } from '@/lib/server/workspace-mutations';

/**
 * Why the agent may not go live yet: the version it would run has never been tried to the end, or
 * its newest evaluation failed.
 */
export async function liveBlocker(tx: Tx | Db, agentId: string) {
  const configurationId = await activeConfigurationId(tx, agentId);
  if (!configurationId) return 'Write the brief before going live.';
  const [checked] = await tx
    .select({ id: agentSessions.id })
    .from(agentSessions)
    .innerJoin(sessionEntries, eq(sessionEntries.sessionId, agentSessions.id))
    .where(
      and(
        eq(agentSessions.agentId, agentId),
        eq(agentSessions.configurationId, configurationId),
        inArray(agentSessions.kind, ['playground', 'evaluation']),
        eq(sessionEntries.kind, 'assistant'),
        // The agent came to an end by itself: it answered, or chose to wait.
        sql`NOT EXISTS (SELECT 1 FROM ${sessionToolCalls}
          WHERE ${sessionToolCalls.sessionId} = ${sessionEntries.sessionId}
            AND ${sessionToolCalls.seq} = ${sessionEntries.seq}
            AND (${sessionToolCalls.tool} <> 'sleep' OR ${sessionToolCalls.status} <> 'done'))`,
      ),
    )
    .limit(1);
  if (!checked)
    return 'This version has not been checked yet. Try it out or run an evaluation, then go live.';
  const [evaluated] = await tx
    .select({ status: evaluationComparisons.status })
    .from(evaluationComparisons)
    .where(
      and(
        eq(evaluationComparisons.agentId, agentId),
        or(
          eq(evaluationComparisons.leftConfigurationId, configurationId),
          eq(evaluationComparisons.rightConfigurationId, configurationId),
        ),
        inArray(evaluationComparisons.status, ['completed', 'failed']),
      ),
    )
    .orderBy(desc(evaluationComparisons.createdAt))
    .limit(1);
  return evaluated?.status === 'failed'
    ? 'The newest evaluation of this version failed. Run it again, then go live.'
    : null;
}

/** Cancel what waits when an agent is paused or stopped, and record how much that was. */
async function cancelWaitingWork(
  tx: Tx,
  actor: string,
  agent: { id: string; name: string },
  next: 'paused' | 'stopped',
) {
  const cancelledIds = await cancelWorkForLifecycle(agent.id, next, tx);
  await tx.insert(audit).values({
    actor,
    action:
      next === 'stopped'
        ? `Cancelled ${cancelledIds.length} pending/claimed job(s) for ${agent.name} on stopped`
        : `Cancelled ${cancelledIds.length} pending job(s) for ${agent.name} on paused`,
  });
}

/** Archiving stops the agent and takes it out of the lists. Restoring leaves it stopped. */
export async function persistArchived(actor: string, agentId: string, archived: boolean) {
  requirePrincipalScope('admin');
  return await db().transaction(async (tx) => {
    const [agent] = await tx.select().from(agents).where(eq(agents.id, agentId)).for('update');
    if (!agent) return { error: 'Agent not found.' };
    if (Boolean(agent.archivedAt) !== archived) {
      await tx
        .update(agents)
        .set(archived ? { archivedAt: new Date(), lifecycle: 'stopped' } : { archivedAt: null })
        .where(eq(agents.id, agentId));
      await tx
        .insert(audit)
        .values({ actor, action: `${archived ? 'Archived' : 'Restored'} ${agent.name}` });
      if (archived && agent.lifecycle !== 'stopped')
        await cancelWaitingWork(tx, actor, agent, 'stopped');
    }
    return {
      message: archived ? `${agent.name} is archived.` : `${agent.name} is restored and stopped.`,
    };
  });
}

export async function persistLifecycle(
  actor: string,
  agentId: string,
  next: LifecycleState,
  /** Refuse unless the locked row is in one of these states (external callers). */
  from?: readonly LifecycleState[],
) {
  const parsed = lifecycleSchema.safeParse(next);
  if (!parsed.success) return { error: 'Choose a valid lifecycle state.' as const };

  return await db().transaction(async (tx) => {
    const agent = (await tx.select().from(agents).where(eq(agents.id, agentId)).for('update')).at(
      0,
    );
    if (!agent) return { error: 'Agent not found.' as const };
    // Pausing and resuming a paused agent into shadow are operate decisions;
    // going live, leaving live and restarting a stopped agent are admin ones.
    const operable =
      agent.lifecycle === parsed.data ||
      parsed.data === 'paused' ||
      (parsed.data === 'shadow' && agent.lifecycle === 'paused');
    requirePrincipalScope(operable ? 'operate' : 'admin');
    if (agent.archivedAt) return { error: 'This agent is archived. Restore it first.' };
    if (from && agent.lifecycle !== parsed.data && !from.includes(agent.lifecycle)) {
      return {
        error: `The agent is ${lifecycleLabels[agent.lifecycle].toLowerCase()}; this change is not available from that state.`,
      };
    }
    if (agent.lifecycle === parsed.data) {
      return { message: `Already in ${lifecycleLabels[parsed.data].toLowerCase()} mode.` };
    }

    if (parsed.data === 'live') {
      const blocker = await liveBlocker(tx, agentId);
      if (blocker) return { error: blocker };
    }

    await tx.update(agents).set({ lifecycle: parsed.data }).where(eq(agents.id, agentId));
    await tx.insert(audit).values({
      actor,
      action: `Changed ${agent.name} lifecycle to ${parsed.data}`,
    });

    if (shouldCancelPendingJobs(parsed.data))
      await cancelWaitingWork(tx, actor, agent, parsed.data);

    if (canAcceptBackgroundWork(parsed.data)) {
      const version = (
        await tx
          .select()
          .from(configurations)
          .where(activeConfiguration(agentId))
          .orderBy(desc(configurations.version))
          .limit(1)
      ).at(0);
      if (version) await scheduleChannelWork(tx, agentId, configSchema.parse(version.config));
      if (canAcceptBackgroundWork(agent.lifecycle))
        await tellMission(tx, agentId, {
          key: `lifecycle:${randomUUID()}`,
          source: 'orbit',
          type: 'lifecycle.changed',
          body:
            parsed.data === 'live'
              ? 'Your administrator took you live. What you send now goes out, except where approval is required.'
              : 'Your administrator moved you to practice. Nothing you send leaves Orbit now: it is recorded or waits for approval.',
        });
      else await startMission(tx, agentId);
    }

    return {
      message:
        parsed.data === 'live'
          ? `${agent.name} is live.`
          : `${agent.name} is now in ${lifecycleLabels[parsed.data].toLowerCase()} mode.`,
    };
  });
}

/**
 * Saves an agent's budgets. Pass a function to change the stored budgets: it
 * runs on the current values with the agent row locked, so concurrent partial
 * edits cannot overwrite each other.
 */
export async function persistBudgets(
  actor: string,
  agentId: string,
  budgets: AgentBudgets | ((current: AgentBudgets) => AgentBudgets),
) {
  requirePrincipalScope('admin');
  const result = await db().transaction(
    async (tx): Promise<{ error: string } | { budgets: AgentBudgets }> => {
      const [agent] = await tx
        .select({ name: agents.name, budgets: agents.budgets })
        .from(agents)
        .where(eq(agents.id, agentId))
        .for('update');
      if (!agent) return { error: 'Agent not found.' };
      const next = typeof budgets === 'function' ? budgets(parseBudgets(agent.budgets)) : budgets;
      const parsed = budgetsSchema.safeParse({ ...budgetDefaults, ...next });
      if (!parsed.success) return { error: 'Check budget values stay within allowed ranges.' };
      await tx.update(agents).set({ budgets: parsed.data }).where(eq(agents.id, agentId));
      await tx.insert(audit).values({ actor, action: `Updated budgets for ${agent.name}` });
      await wakeAfterError(tx, agentId);
      return { budgets: parsed.data };
    },
  );
  if ('error' in result) return result;
  return { message: 'Limits saved.', budgets: result.budgets };
}

/** Which actions ask first is chosen with each ability, and stays as it is saved. */
export async function persistApprovalLimits(
  actor: string,
  agentId: string,
  version: number,
  limits: Omit<ApprovalSettings, 'approvalTools'>,
) {
  return db().transaction(async (tx) => {
    const agent = (await tx.select().from(agents).where(eq(agents.id, agentId)).for('update')).at(
      0,
    );
    if (!agent) return { error: 'Agent not found.' };
    const current = (
      await tx
        .select()
        .from(configurations)
        .where(eq(configurations.agentId, agentId))
        .orderBy(desc(configurations.version))
        .limit(1)
    ).at(0);
    if (current?.version !== version) {
      return { error: 'Configuration changed. Refresh the workspace and try again.' };
    }
    const { approvalTools, approvalExpiresAfterHours, approvalSpendCents } = agent;
    const settings = { ...(current.approvalSettings ?? { approvalTools }), ...limits };
    await tx
      .update(configurations)
      .set({
        approvalSettings: {
          approvalTools,
          approvalExpiresAfterHours,
          approvalSpendCents,
        },
      })
      .where(and(eq(configurations.agentId, agentId), isNull(configurations.approvalSettings)));
    await tx.insert(configurations).values({
      agentId,
      version: version + 1,
      config: current.config,
      approvalSettings: settings,
      actor,
    });
    if (agent.draftHold)
      await releaseDraftHold(tx, actor, agent, version + 1, current.config, settings);
    else if (!agent.pinnedConfigurationId)
      await tx.update(agents).set(settings).where(eq(agents.id, agentId));
    await tx.insert(audit).values({
      actor,
      action: `Changed approval limits for ${agent.name} in configuration v${version + 1}`,
    });
    return {
      message: 'Approval limits saved.',
      notice:
        agent.pinnedConfigurationId && !agent.draftHold
          ? 'Saved in a new version. This agent runs an older one, so nothing changes until you switch.'
          : undefined,
    };
  });
}
