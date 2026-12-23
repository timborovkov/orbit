import 'server-only';

import { and, desc, eq, isNull } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { environmentTregKey } from '@/lib/runtime/treg/settings';
import { agentMcpConnections, recipientConsents, tregCredentials } from '@/lib/schema';
import type { AgentView } from '@/lib/server/agent-queries';
import { getMailbox } from '@/lib/server/email-queries';
import { getRoutineBoard } from '@/lib/server/routine-board';
import { assignedCatalog, recentTregActivity } from '@/lib/server/treg-catalog';
import { getXReplyConnection } from '@/lib/server/x-reply-connection';
import type { TregKeySource } from '@/lib/treg';

/** Whom the agent may write to and how that was agreed, newest first. */
export async function listConsents(id: string) {
  await requireAdmin();
  return db()
    .select({
      recipient: recipientConsents.recipient,
      scope: recipientConsents.scope,
      evidence: recipientConsents.evidence,
      granted: recipientConsents.granted,
    })
    .from(recipientConsents)
    .where(and(eq(recipientConsents.agentId, id), isNull(recipientConsents.introductionId)))
    .orderBy(desc(recipientConsents.updatedAt))
    .limit(50);
}

/** The connected tools an agent may use, and which of their functions. */
export async function listAgentMcpSelections(id: string) {
  await requireAdmin();
  return db()
    .select({
      connectionId: agentMcpConnections.connectionId,
      toolNames: agentMcpConnections.toolNames,
    })
    .from(agentMcpConnections)
    .where(eq(agentMcpConnections.agentId, id));
}

/** Paid lookups: whose key pays, which ones are allowed and what they were used for lately. */
export async function getTregAccess(id: string, enabledTools: string[]) {
  await requireAdmin();
  const [keys, activity, grants] = await Promise.all([
    db()
      .select({ id: tregCredentials.agentId })
      .from(tregCredentials)
      .where(eq(tregCredentials.agentId, id)),
    recentTregActivity(id),
    assignedCatalog(enabledTools),
  ]);
  const keySource: TregKeySource = keys.length
    ? 'agent'
    : environmentTregKey(process.env.TREG_API_KEY)
      ? 'environment'
      : 'missing';
  return { keySource, activity, grants };
}

/** What an agent does, where it does it and what each part does next. */
export async function getRoutineInput(
  { agent, current, workspaceApprovalTools }: AgentView,
  now: Date,
  xConnection?: 'connected' | 'cancelled' | 'failed',
) {
  const [{ mailbox, configured }, xAccount, board] = await Promise.all([
    getMailbox(agent.id),
    getXReplyConnection(agent.id, xConnection),
    getRoutineBoard(agent.id, now),
  ]);
  return {
    mailbox,
    emailConfigured: configured,
    routines: {
      lifecycle: agent.lifecycle,
      config: current.config,
      xAccount,
      emailAddress: mailbox?.enabled ? mailbox.address : undefined,
      approvalTools: (current.approvalSettings ?? agent).approvalTools,
      workspaceApprovalTools,
      enabledTools: agent.enabledTools,
      board,
    },
  };
}
