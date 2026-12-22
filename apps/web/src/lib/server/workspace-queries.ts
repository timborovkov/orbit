import 'server-only';
import { asc, desc, eq, sql } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { actionIntents, agents, audit, controls, runs, templates } from '@/lib/schema';
import { getPendingApprovalCount } from '@/lib/server/approval-queries';
import { recentFailure } from '@/lib/server/run-queries';
import { startingToolLibrary } from '@/lib/server/starting-tools';

export async function getGlobalPause() {
  await requireAdmin();
  const [row] = await db()
    .select({ paused: controls.paused })
    .from(controls)
    .where(eq(controls.id, 1))
    .limit(1);
  return { paused: row?.paused ?? true };
}

/** What the navigation shows on every page. */
export async function getConsoleHeader() {
  const email = await requireAdmin();
  const [pendingApprovalCount, team] = await Promise.all([
    getPendingApprovalCount(),
    db()
      .select({
        id: agents.id,
        name: agents.name,
        pictureKey: agents.pictureKey,
        lifecycle: agents.lifecycle,
      })
      .from(agents)
      .orderBy(asc(agents.name), asc(agents.id)),
  ]);
  return { email, pendingApprovalCount, agents: team };
}

export async function listAgentOptions() {
  await requireAdmin();
  return db().select({ id: agents.id, name: agents.name }).from(agents).orderBy(asc(agents.name));
}

export async function getOverview() {
  await requireAdmin();
  return { data: loadOverviewData() };
}

async function loadAgentDirectory() {
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [team, presets, approvals, activity] = await Promise.all([
    db()
      .select({
        id: agents.id,
        name: agents.name,
        lifecycle: agents.lifecycle,
        mission: agents.mission,
        pictureKey: agents.pictureKey,
      })
      .from(agents)
      .orderBy(desc(agents.createdAt), asc(agents.name)),
    db().select().from(templates).orderBy(asc(templates.title)),
    db()
      .select({ agentId: actionIntents.agentId, count: sql<number>`count(*)::int` })
      .from(actionIntents)
      .where(eq(actionIntents.reviewStatus, 'pending'))
      .groupBy(actionIntents.agentId),
    // One indexed lookup per agent on (agent_id, created_at), never a scan of all runs.
    db().execute<{
      agent_id: string;
      last_worked_at: string | null;
      recent_failures: number;
      problem: string | null;
    }>(sql`
      SELECT a.id AS agent_id, m.last_error AS problem,
        greatest(
          (SELECT r.created_at FROM simulation_runs r WHERE r.agent_id = a.id
            ORDER BY r.created_at DESC LIMIT 1),
          (SELECT e.created_at FROM session_entries e
            WHERE e.session_id = m.id AND e.kind = 'assistant' ORDER BY e.seq DESC LIMIT 1)
        ) AS last_worked_at,
        (SELECT count(*)::int FROM ${runs} WHERE ${runs.agentId} = a.id
          AND ${recentFailure(dayAgo)}) AS recent_failures
      FROM agents a LEFT JOIN agent_sessions m ON m.agent_id = a.id AND m.kind = 'mission'`),
  ]);
  const pendingByAgent = new Map(approvals.map((row) => [row.agentId, row.count]));
  const activityByAgent = new Map([...activity].map((row) => [row.agent_id, row]));
  return {
    team: team.map((agent) => {
      const work = activityByAgent.get(agent.id);
      return {
        ...agent,
        pendingApprovals: pendingByAgent.get(agent.id) ?? 0,
        recentFailures: Number(work?.recent_failures ?? 0),
        /** Why its last step failed, until a later one works. */
        problem: work?.problem ?? null,
        lastWorkedAt: work?.last_worked_at ? new Date(work.last_worked_at) : null,
      };
    }),
    presets: presets.map(({ id, title, config }) => ({
      id,
      title,
      mission: config.mission,
      role: config.role,
      personality: config.personality,
      instructions: config.instructions,
    })),
  };
}

export async function getAgentDirectory() {
  await requireAdmin();
  return loadAgentDirectory();
}

async function loadOverviewData() {
  const [directory, events, state] = await Promise.all([
    loadAgentDirectory(),
    db()
      .select({
        id: audit.id,
        actor: audit.actor,
        action: audit.action,
        createdAt: audit.createdAt,
      })
      .from(audit)
      .orderBy(desc(audit.createdAt))
      .limit(12),
    db().select({ paused: controls.paused }).from(controls).where(eq(controls.id, 1)).limit(1),
  ]);
  return { ...directory, events, state };
}

export async function getTemplates() {
  const email = await requireAdmin();
  const [items, [workspace], library] = await Promise.all([
    db().select().from(templates).orderBy(asc(templates.title)),
    db()
      .select({ defaults: controls.toolDefaults, revision: controls.toolDefaultsRevision })
      .from(controls)
      .where(eq(controls.id, 1)),
    startingToolLibrary(db()),
  ]);
  return { email, items, workspace, options: library.options };
}
export async function getAgentPictureKey(id: string) {
  await requireAdmin();
  return (
    (await db().select({ key: agents.pictureKey }).from(agents).where(eq(agents.id, id))).at(0)
      ?.key ?? null
  );
}
