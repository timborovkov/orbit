import 'server-only';
import { asc, desc, eq, sql } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { actionIntents, agents, controls, runs, templates } from '@/lib/schema';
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
        archived: sql<boolean>`${agents.archivedAt} IS NOT NULL`,
      })
      .from(agents)
      .orderBy(asc(agents.name), asc(agents.id)),
  ]);
  return {
    email,
    pendingApprovalCount,
    agents: team.filter(({ archived }) => !archived),
    hasAgents: team.length > 0,
  };
}

/**
 * Every agent with what it is doing and what waits on the administrator, the archived ones apart,
 * and the templates.
 */
export async function getAgentDirectory() {
  await requireAdmin();
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [team, presets, approvals, activity] = await Promise.all([
    db()
      .select({
        id: agents.id,
        name: agents.name,
        lifecycle: agents.lifecycle,
        mission: agents.mission,
        archived: sql<boolean>`${agents.archivedAt} IS NOT NULL`,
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
      recent_failures: number;
      problem: string | null;
      status: string | null;
      wake_at: string | null;
      wake_reason: string | null;
      x_reconnect: string | null;
      x_unpaid: boolean;
    }>(sql`
      SELECT a.id AS agent_id, m.last_error AS problem, m.status, m.wake_at,
        left(m.wake_reason, 300) AS wake_reason,
        (SELECT username FROM x_reply_credentials x
          WHERE x.agent_id = a.id AND x.revoked_at IS NOT NULL) AS x_reconnect,
        EXISTS (SELECT 1 FROM x_reply_credentials x WHERE x.agent_id = a.id AND x.revoked_at IS NULL
          AND x.out_of_credits_at > now() - interval '1 day') AS x_unpaid,
        (SELECT count(*)::int FROM ${runs} WHERE ${runs.agentId} = a.id
          AND ${recentFailure(dayAgo)}) AS recent_failures
      FROM agents a LEFT JOIN agent_sessions m ON m.agent_id = a.id AND m.kind = 'mission'`),
  ]);
  const pendingByAgent = new Map(approvals.map((row) => [row.agentId, row.count]));
  const activityByAgent = new Map([...activity].map((row) => [row.agent_id, row]));
  const everyone = team.map((agent) => {
    const work = activityByAgent.get(agent.id);
    return {
      ...agent,
      pendingApprovals: pendingByAgent.get(agent.id) ?? 0,
      recentFailures: Number(work?.recent_failures ?? 0),
      /** Why its last step failed, until a later one works. */
      problem: work?.problem ?? null,
      /** The X account that no longer lets Orbit in. */
      xReconnect: work?.x_reconnect ?? null,
      /** X refuses its calls, because the API balance is empty. */
      xUnpaid: work?.x_unpaid ?? false,
      /** What it is doing, once it has started. */
      work: work?.status
        ? {
            status: work.status,
            wakeAt: work.wake_at ? new Date(work.wake_at) : null,
            wakeReason: work.wake_reason,
          }
        : null,
    };
  });
  return {
    team: everyone.filter(({ archived }) => !archived),
    archived: everyone.filter(({ archived }) => archived),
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

export async function getTemplates() {
  await requireAdmin();
  const [items, [workspace], library] = await Promise.all([
    db().select().from(templates).orderBy(asc(templates.title)),
    db()
      .select({ defaults: controls.toolDefaults, revision: controls.toolDefaultsRevision })
      .from(controls)
      .where(eq(controls.id, 1)),
    startingToolLibrary(db()),
  ]);
  return { items, workspace, options: library.options };
}
export async function getAgentPictureKey(id: string) {
  await requireAdmin();
  return (
    (await db().select({ key: agents.pictureKey }).from(agents).where(eq(agents.id, id))).at(0)
      ?.key ?? null
  );
}
