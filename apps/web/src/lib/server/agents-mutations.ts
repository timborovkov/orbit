import 'server-only';

import { eq } from 'drizzle-orm';

import { budgetDefaults } from '@/lib/budgets';
import { db } from '@/lib/db';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { requirePrincipalScope } from '@/lib/principal';
import { scheduleChannelWork } from '@/lib/runtime/channels/registry';
import { configSchema } from '@/lib/runtime/config';
import { EMAIL_SEND_ACTION } from '@/lib/runtime/outbound/types';
import { startMission } from '@/lib/runtime/sessions/mission';
import { DM_ACTION } from '@/lib/runtime/x/dm/input';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import {
  agentMcpConnections,
  agents,
  agentSkills,
  audit,
  configurations,
  controls,
  templates,
} from '@/lib/schema';
import { startingToolLibrary } from '@/lib/server/starting-tools';
import { emptyToolDefaults, resolveStartingAccess } from '@/lib/tool-access';

/** What a new agent writes under its own name waits until an administrator decides otherwise. */
const reviewedAtFirst: string[] = [EMAIL_SEND_ACTION, X_POST_ACTION, DM_ACTION];

export async function createAgentFromTemplate(
  actor: string,
  templateId: string,
  data: { name: string; mission: string },
) {
  requirePrincipalScope('admin');
  const agentId = await db().transaction(async (tx) => {
    const [template] = await tx
      .select()
      .from(templates)
      .where(eq(templates.id, templateId))
      .for('share');
    if (!template) return null;
    const [workspace] = await tx.select().from(controls).where(eq(controls.id, 1)).for('share');
    const config = configSchema.parse({ ...template.config, ...data });
    const startingAccess = resolveStartingAccess(
      workspace?.toolDefaults ?? emptyToolDefaults,
      template.toolDefaults,
    );
    const { options, skills, remote } = await startingToolLibrary(tx);
    const granted = new Set(startingAccess.enabledTools.filter((id) => Object.hasOwn(options, id)));
    startingAccess.enabledTools = Array.from(granted).filter(
      (id) => !id.startsWith('skill:') && !id.startsWith('mcp:'),
    );
    const agent = (
      await tx
        .insert(agents)
        .values({
          ...data,
          lifecycle: 'shadow',
          budgets: budgetDefaults,
          approvalTools: reviewedAtFirst,
          ...startingAccess,
        })
        .returning()
    ).at(0);
    if (!agent) throw new Error('Agent insert failed');
    const attachments = skills
      .filter((s) => granted.has('skill:' + s.name))
      .map((s) => ({ agentId: agent.id, skillId: s.id }));
    if (attachments.length) await tx.insert(agentSkills).values(attachments);
    const toolsByConnection = new Map<string, string[]>();
    for (const item of remote.filter((r) => granted.has(r.id)))
      toolsByConnection.set(item.connectionId, [
        ...(toolsByConnection.get(item.connectionId) ?? []),
        item.tool,
      ]);
    if (toolsByConnection.size)
      await tx.insert(agentMcpConnections).values(
        Array.from(toolsByConnection, ([connectionId, toolNames]) => ({
          connectionId,
          toolNames,
          agentId: agent.id,
        })),
      );
    await tx.insert(configurations).values({
      agentId: agent.id,
      version: 1,
      actor,
      config,
      approvalSettings: {
        approvalTools: reviewedAtFirst,
        approvalExpiresAfterHours: null,
        approvalOnReject: 'continue',
        approvalSpendCents: null,
      },
    });
    await tx.insert(audit).values({
      actor,
      action: `Created shadow agent: ${data.name} (workspace tools v${workspace?.toolDefaultsRevision ?? 1}, template ${template.id} v${template.revision})`,
    });
    if (canAcceptBackgroundWork(agent.lifecycle)) {
      await scheduleChannelWork(tx, agent.id, config);
      await startMission(tx, agent.id);
    }
    return agent.id;
  });
  if (!agentId) return { ok: false as const, errors: { name: ['Choose an available template.'] } };
  return { ok: true as const, agentId };
}
