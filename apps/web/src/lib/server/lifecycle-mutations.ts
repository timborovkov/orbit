import { activeConfiguration } from '@/lib/runtime/active-configuration';
import 'server-only';

import { and, desc, eq, isNull } from 'drizzle-orm';

import { type AgentBudgets, budgetDefaults, budgetsSchema } from '@/lib/budgets';
import { db } from '@/lib/db';
import {
  canAcceptBackgroundWork,
  lifecycleLabels,
  lifecycleSchema,
  type LifecycleState,
  shouldCancelPendingJobs,
} from '@/lib/lifecycle';
import { cancelWorkForLifecycle } from '@/lib/lifecycle-work';
import { requirePrincipalScope } from '@/lib/principal';
import { scheduleChannelWork } from '@/lib/runtime/channels/registry';
import { configSchema } from '@/lib/runtime/config';
import { agents, type ApprovalSettings, audit, configurations } from '@/lib/schema';
import { releaseDraftHold } from '@/lib/server/workspace-mutations';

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
    if (from && agent.lifecycle !== parsed.data && !from.includes(agent.lifecycle)) {
      return {
        error: `The agent is ${lifecycleLabels[agent.lifecycle].toLowerCase()}; this change is not available from that state.`,
      };
    }
    if (agent.lifecycle === parsed.data) {
      return { message: `Lifecycle already ${lifecycleLabels[parsed.data].toLowerCase()}.` };
    }

    await tx.update(agents).set({ lifecycle: parsed.data }).where(eq(agents.id, agentId));
    await tx.insert(audit).values({
      actor,
      action: `Changed ${agent.name} lifecycle to ${parsed.data}`,
    });

    if (shouldCancelPendingJobs(parsed.data)) {
      const cancelledIds = await cancelWorkForLifecycle(
        agentId,
        parsed.data === 'stopped' ? 'stopped' : 'paused',
        tx,
      );
      await tx.insert(audit).values({
        actor,
        action:
          parsed.data === 'stopped'
            ? `Cancelled ${cancelledIds.length} pending/claimed job(s) for ${agent.name} on stopped`
            : `Cancelled ${cancelledIds.length} pending job(s) for ${agent.name} on paused`,
      });
    }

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
    }

    return {
      message:
        parsed.data === 'live'
          ? 'Live lifecycle saved. Channel actions can dispatch when policy allows.'
          : `Lifecycle set to ${lifecycleLabels[parsed.data].toLowerCase()}.`,
    };
  });
}

export async function persistBudgets(actor: string, agentId: string, budgets: AgentBudgets) {
  requirePrincipalScope('admin');
  const parsed = budgetsSchema.safeParse({ ...budgetDefaults, ...budgets });
  if (!parsed.success) return { error: 'Check budget values stay within allowed ranges.' as const };

  const updated = await db().transaction(async (tx) => {
    const rows = await tx
      .update(agents)
      .set({ budgets: parsed.data })
      .where(eq(agents.id, agentId))
      .returning({ id: agents.id, name: agents.name });
    if (!rows.length) return false;
    await tx.insert(audit).values({
      actor,
      action: `Updated budgets for ${rows[0].name}`,
    });
    return true;
  });
  if (!updated) return { error: 'Agent not found.' as const };
  return { message: 'Budgets saved.' };
}

export async function persistApprovalTools(
  actor: string,
  agentId: string,
  version: number,
  settings: ApprovalSettings,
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
    const { approvalTools, approvalExpiresAfterHours, approvalOnReject, approvalSpendCents } =
      agent;
    await tx
      .update(configurations)
      .set({
        approvalSettings: {
          approvalTools,
          approvalExpiresAfterHours,
          approvalOnReject,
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
      action: `Changed approval requirements for ${agent.name} in configuration v${version + 1}`,
    });
    return { message: 'Approval requirements saved.' };
  });
}
