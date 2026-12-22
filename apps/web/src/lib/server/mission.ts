import 'server-only';

import { randomUUID } from 'node:crypto';

import { and, eq } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db, type Tx } from '@/lib/db';
import { requirePrincipalScope } from '@/lib/principal';
import { agentTimeZone } from '@/lib/runtime/agent-clock';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import {
  deleteSchedule,
  listSchedules,
  saveSchedule,
  type ScheduleInput,
} from '@/lib/runtime/schedules/store';
import { activeConfig } from '@/lib/runtime/sessions/mission';
import { postToMission } from '@/lib/runtime/sessions/store';
import { agentSessions, audit } from '@/lib/schema';

const missing = { error: 'Agent not found.' };

async function timeZoneOf(tx: Tx, agentId: string) {
  const config = await activeConfig(tx, agentId);
  return config ? agentTimeZone(config) : 'UTC';
}

/** Write to the agent itself. A paused agent reads it after it resumes. */
export async function messageMission(actor: string, agentId: string, text: string) {
  requirePrincipalScope('operate');
  return await db().transaction(async (tx) => {
    const agent = await lockApprovalAgent(tx, agentId);
    if (!agent) return missing;
    if (agent.lifecycle === 'stopped')
      return { error: `${agent.name} is stopped, so it does not read messages.` };
    const posted = await postToMission(tx, agentId, {
      key: `message:${randomUUID()}`,
      source: 'administrator',
      type: 'message',
      body: text,
    });
    if (posted === 'ended') return { error: 'Write the brief first.' };
    await tx.insert(audit).values({ actor, action: `Sent a message to ${agent.name}` });
    return {
      message:
        agent.lifecycle === 'paused'
          ? `Sent. ${agent.name} reads it when you resume it.`
          : `Sent. ${agent.name} reads it with its next step.`,
    };
  });
}

/** Add a reminder to the agent, or change one of the administrator's own. */
export async function persistSchedule(
  actor: string,
  agentId: string,
  input: ScheduleInput,
  scheduleId?: string,
) {
  requirePrincipalScope('operate');
  return await db().transaction(async (tx) => {
    const agent = await lockApprovalAgent(tx, agentId);
    if (!agent) return missing;
    const saved = await saveSchedule(
      tx,
      {
        agentId,
        owner: 'administrator',
        createdBy: actor,
        timeZone: await timeZoneOf(tx, agentId),
      },
      input,
      scheduleId,
    );
    if ('error' in saved) return { error: saved.error };
    await tx.insert(audit).values({
      actor,
      action: `${scheduleId ? 'Changed' : 'Added'} a schedule for ${agent.name}`,
    });
    return { message: 'Schedule saved.', schedule: saved };
  });
}

export async function removeSchedule(actor: string, agentId: string, scheduleId: string) {
  requirePrincipalScope('operate');
  return await db().transaction(async (tx) => {
    const agent = await lockApprovalAgent(tx, agentId);
    if (!agent) return missing;
    const removed = await deleteSchedule(tx, agentId, 'administrator', scheduleId);
    if ('error' in removed) return { error: removed.error };
    await tx.insert(audit).values({ actor, action: `Removed a schedule of ${agent.name}` });
    return { message: 'Schedule removed.' };
  });
}

export async function getSchedules(agentId: string) {
  await requireAdmin();
  return await listSchedules(db(), agentId);
}

/** What the agent is doing now: its plan and notes, and when and why it wakes next. */
export async function getMission(agentId: string) {
  await requireAdmin();
  const [mission] = await db()
    .select({
      id: agentSessions.id,
      status: agentSessions.status,
      plan: agentSessions.plan,
      notes: agentSessions.notes,
      wakeAt: agentSessions.wakeAt,
      wakeReason: agentSessions.wakeReason,
      lastError: agentSessions.lastError,
      updatedAt: agentSessions.updatedAt,
    })
    .from(agentSessions)
    .where(and(eq(agentSessions.agentId, agentId), eq(agentSessions.kind, 'mission')));
  return mission ?? null;
}
export type Mission = NonNullable<Awaited<ReturnType<typeof getMission>>>;
