import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';

import { db, type Tx } from '@/lib/db';
import { canAcceptBackgroundWork } from '@/lib/lifecycle';
import { activeConfiguration } from '@/lib/runtime/active-configuration';
import { agentTimeZone } from '@/lib/runtime/agent-clock';
import { lockApprovalAgent } from '@/lib/runtime/approval-work';
import { type AgentConfig, configSchema, defaultLimits } from '@/lib/runtime/config';
import { environmentOpenRouterKey } from '@/lib/runtime/openrouter-key';
import { deliverSchedules, moveSchedules } from '@/lib/runtime/schedules/store';
import {
  postEvent,
  postToMission,
  reconcileSessions,
  type SessionEvent,
  wakeAfterError,
} from '@/lib/runtime/sessions/store';
import { agents, agentSessions, audit, configurations, credentials } from '@/lib/schema';

const missionOf = (agentId: string) =>
  and(eq(agentSessions.agentId, agentId), eq(agentSessions.kind, 'mission'));

export async function activeConfig(tx: Tx, agentId: string) {
  const [row] = await tx
    .select({ config: configurations.config })
    .from(configurations)
    .where(activeConfiguration(agentId))
    .orderBy(desc(configurations.version))
    .limit(1);
  return row?.config;
}

/** Whether the agent can work: it has a mission, and a key to call a model with. */
async function isUsable(tx: Tx, agentId: string) {
  if (!(await activeConfig(tx, agentId))?.mission.trim()) return false;
  if (environmentOpenRouterKey()) return true;
  const [own] = await tx
    .select({ id: credentials.agentId })
    .from(credentials)
    .where(eq(credentials.agentId, agentId));
  return Boolean(own);
}

/**
 * Called with the agent locked, whenever it may have become able to work. Until its mission and
 * model key are there it stays idle, and `reconcileMissions` starts it once they are.
 */
export async function startMission(tx: Tx, agentId: string) {
  if (!(await isUsable(tx, agentId))) return;
  await wakeAfterError(tx, agentId);
  await postToMission(tx, agentId, {
    key: `started:${randomUUID()}`,
    source: 'orbit',
    type: 'agent.started',
    body: 'Your administrator started you. Look at your mission and plan, and carry on.',
  });
}

/** Tell the mission something about itself. An agent without one learns it when it starts. */
export async function tellMission(tx: Tx, agentId: string, event: SessionEvent) {
  const [mission] = await tx
    .select({ id: agentSessions.id })
    .from(agentSessions)
    .where(missionOf(agentId));
  if (mission) await postEvent(tx, mission.id, event);
}

/**
 * Hand an administrator's words to the mission, from the console, the operations layer or the
 * private chat. A paused agent reads them after it resumes. `key` keeps a repeat from counting.
 */
export async function messageMission(
  tx: Tx,
  agentId: string,
  { key, actor, body }: { key: string; actor: string; body: string },
) {
  const agent = await lockApprovalAgent(tx, agentId);
  if (!agent) return { error: 'Agent not found.' };
  if (agent.lifecycle === 'stopped')
    return { error: `${agent.name} is stopped, so it does not read messages.` };
  const posted = await postToMission(tx, agentId, {
    key,
    source: 'administrator',
    type: 'message',
    body,
  });
  if (posted === 'ended') return { error: 'Write the brief first.' };
  if (posted === 'posted')
    await tx.insert(audit).values({ actor, action: `Sent a message to ${agent.name}` });
  return { agent, posted };
}

const shown = [
  ['name', 'your name'],
  ['role', 'your role'],
  ['personality', 'your personality'],
  ['mission', 'your mission'],
  ['instructions', 'your instructions'],
  ['engagementCriteria', 'what to engage with'],
  ['xSearchQueries', 'your X searches'],
  ['routines', 'the guidance for your routines'],
  ['timeZone', 'your time zone'],
  ['limits', 'your limits'],
] as const satisfies readonly (readonly [keyof AgentConfig, string])[];

/** Called with the agent locked, once another configuration is the active one. */
export async function configurationActivated(
  tx: Tx,
  agentId: string,
  before: AgentConfig,
  after: AgentConfig,
  version: number,
) {
  // A change of model, for one, is not told to the agent but may be what its work waited for.
  await wakeAfterError(tx, agentId);
  const [from, to] = [agentTimeZone(before), agentTimeZone(after)];
  if (from !== to) await moveSchedules(tx, agentId, from, to);
  const [left, right] = [before, after].map((config) => {
    const parsed = configSchema.safeParse(config).data ?? config;
    return { ...parsed, limits: parsed.limits ?? defaultLimits };
  });
  const changed = shown.flatMap(([key, label]) =>
    isDeepStrictEqual(left[key], right[key]) ? [] : [label],
  );
  if (!changed.length) return;
  await tellMission(tx, agentId, {
    key: `configuration:${randomUUID()}`,
    source: 'orbit',
    type: 'configuration.changed',
    body: `Your administrator changed ${changed.join(', ')}. Version ${version} is active and is what you see above this log. Check that your plan still fits.`,
  });
}

/** Start the missions of active agents that have none, such as right after the cutover. */
async function startMissions() {
  const missing = await db()
    .select({ id: agents.id })
    .from(agents)
    .leftJoin(credentials, eq(credentials.agentId, agents.id))
    .where(
      and(
        inArray(agents.lifecycle, ['shadow', 'live']),
        sql`btrim(${agents.mission}) <> ''`,
        environmentOpenRouterKey() ? undefined : isNotNull(credentials.agentId),
        sql`NOT EXISTS (SELECT 1 FROM ${agentSessions} WHERE ${agentSessions.agentId} = ${agents.id} AND ${agentSessions.kind} = 'mission')`,
      ),
    )
    .orderBy(asc(agents.createdAt))
    .limit(100);
  for (const { id } of missing)
    await db().transaction(async (tx) => {
      const [agent] = await tx
        .select({ lifecycle: agents.lifecycle })
        .from(agents)
        .where(eq(agents.id, id))
        .for('update');
      if (!agent || !canAcceptBackgroundWork(agent.lifecycle)) return;
      const [mission] = await tx
        .select({ id: agentSessions.id })
        .from(agentSessions)
        .where(missionOf(id));
      if (!mission) await startMission(tx, id);
    });
}

/** Keep every active agent at work. Runs in the worker's reconcile loop. */
export async function reconcileMissions() {
  await startMissions();
  await deliverSchedules(async (tx, agentId) => {
    const config = await activeConfig(tx, agentId);
    return config ? agentTimeZone(config) : 'UTC';
  });
  await reconcileSessions();
}
