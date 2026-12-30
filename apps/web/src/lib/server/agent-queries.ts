import 'server-only';

import { cache } from 'react';

import { and, desc, eq, inArray, sql } from 'drizzle-orm';

import { agentSetup } from '@/lib/agent-setup';
import { requireAdmin } from '@/lib/auth';
import { parseBudgets } from '@/lib/budgets';
import { db } from '@/lib/db';
import { openRouterKeySource } from '@/lib/runtime/openrouter-key';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import { agents, configurations, controls, credentials, runs, usageCounters } from '@/lib/schema';
import { getPendingApprovalCount } from '@/lib/server/approval-queries';
import { liveBlocker } from '@/lib/server/lifecycle-mutations';
import { recentFailure } from '@/lib/server/run-queries';

/**
 * One agent with its newest saved settings and the workspace rules that apply to it. Memoized for
 * the request, so the layout and the page of an agent share it.
 */
export const getAgent = cache(async function getAgent(id: string) {
  await requireAdmin();
  const [[agent], [current], [workspace]] = await Promise.all([
    db().select().from(agents).where(eq(agents.id, id)),
    db()
      .select()
      .from(configurations)
      .where(eq(configurations.agentId, id))
      .orderBy(desc(configurations.version))
      .limit(1),
    db()
      .select({ paused: controls.paused, approvalTools: controls.approvalTools })
      .from(controls)
      .where(eq(controls.id, 1))
      .limit(1),
  ]);
  if (!agent || !current) return null;
  return {
    agent: { ...agent, budgets: parseBudgets(agent.budgets) },
    current,
    globalPaused: workspace?.paused ?? true,
    workspaceApprovalTools: workspace?.approvalTools ?? [],
  };
});
export type AgentView = NonNullable<Awaited<ReturnType<typeof getAgent>>>;

/** Whether each channel holds anything to review, across every page of its inbox. */
async function getInboxPresence(agentId: string) {
  const [row] = await db().execute<{ email: boolean; dms: boolean; reply_reviews: boolean }>(sql`
    SELECT
      EXISTS (SELECT 1 FROM email_messages WHERE agent_id = ${agentId}) AS email,
      EXISTS (SELECT 1 FROM x_dm_threads t JOIN x_reply_credentials c
        ON c.agent_id = t.agent_id AND c.user_id = t.account_id WHERE t.agent_id = ${agentId}) AS dms,
      EXISTS (SELECT 1 FROM x_reply_reviews r LEFT JOIN x_reply_review_outcomes o
        ON o.review_id = r.id AND o.agent_id = r.agent_id
        WHERE r.agent_id = ${agentId} AND o.review_id IS NULL) AS reply_reviews`);
  return {
    email: Boolean(row?.email),
    dms: Boolean(row?.dms),
    replyReviews: Boolean(row?.reply_reviews),
  };
}

/** Whose OpenRouter key an agent works with. */
export const getAgentKey = cache(async function getAgentKey(id: string) {
  await requireAdmin();
  const keys = await db()
    .select({ agentId: credentials.agentId })
    .from(credentials)
    .where(eq(credentials.agentId, id));
  const hasAgentCredential = keys.length > 0;
  return { hasAgentCredential, keySource: openRouterKeySource(hasAgentCredential) };
});

/** Which places an agent works in, however they are switched on. */
const getChannels = cache(async function getChannels(id: string) {
  const [row] = await db().execute<{
    email: boolean;
    x: boolean;
    dms: boolean;
    sites: boolean;
  }>(sql`
    SELECT
      EXISTS (SELECT 1 FROM email_mailboxes WHERE agent_id = ${id} AND enabled) AS email,
      EXISTS (SELECT 1 FROM x_reply_credentials
        WHERE agent_id = ${id} AND revoked_at IS NULL) AS x,
      EXISTS (SELECT 1 FROM x_reply_credentials
        WHERE agent_id = ${id} AND dm_enabled_at IS NOT NULL) AS dms,
      EXISTS (SELECT 1 FROM browser_accounts WHERE agent_id = ${id})
        OR EXISTS (SELECT 1 FROM browser_sites WHERE agent_id = ${id}) AS sites`);
  return {
    email: Boolean(row?.email),
    x: Boolean(row?.x),
    dms: Boolean(row?.dms),
    sites: Boolean(row?.sites),
  };
});

/** The steps from a new agent to a working one, and why it may not go live yet. */
export const getAgentSetup = cache(async function getAgentSetup(id: string) {
  const [view, { keySource }, channels] = await Promise.all([
    getAgent(id),
    getAgentKey(id),
    getChannels(id),
  ]);
  if (!view) return null;
  const { agent, current } = view;
  const { config } = current;
  const blocker = agent.lifecycle === 'live' ? null : await liveBlocker(db(), id);
  const setup = agentSetup({
    hasModelKey: keySource !== 'none',
    mission: config.mission,
    instructions: config.instructions,
    hasChannel:
      channels.email ||
      channels.x ||
      (!config.xDiscoveryPaused && configuredXQueries(config).length > 0) ||
      // Every agent can read public pages. A site of its own is a place it works.
      (channels.sites && agent.enabledTools.includes('browser.task')),
    liveBlocker: blocker,
    lifecycle: agent.lifecycle,
  });
  // Once live, whatever is missing shows under Needs you instead.
  return {
    setup,
    liveBlocker: blocker,
    settingUp: !setup.ready && agent.lifecycle !== 'live' && !agent.archivedAt,
  };
});

/**
 * Which conversations an agent has a view for. One that is switched off and holds nothing is
 * left out, and without any the agent has no Conversations page in its navigation.
 */
export const getConversationViews = cache(async function getConversationViews(id: string) {
  const [view, channels, holds] = await Promise.all([
    getAgent(id),
    getChannels(id),
    getInboxPresence(id),
  ]);
  return {
    email: channels.email || holds.email,
    dms: channels.dms || holds.dms,
    xReplies: Boolean(view?.agent.manualXReplyReview) || holds.replyReviews,
  };
});

/** The version the agent works with, when that is not simply its newest one. */
async function getRunningVersion(id: string) {
  const pinned = (await getAgent(id))?.agent.pinnedConfigurationId;
  if (!pinned) return;
  const [running] = await db()
    .select({ version: configurations.version })
    .from(configurations)
    .where(eq(configurations.id, pinned));
  return running?.version;
}

/** What the header and the tabs of every page of an agent show. */
export async function getAgentHeader(id: string) {
  const view = await getAgent(id);
  if (!view) return null;
  const { agent, current } = view;
  const [setup, conversations, pendingApprovals, runningVersion] = await Promise.all([
    getAgentSetup(id),
    getConversationViews(id),
    getPendingApprovalCount(id),
    getRunningVersion(id),
  ]);
  return {
    id,
    name: agent.name,
    pictureKey: agent.pictureKey,
    lifecycle: agent.lifecycle,
    archivedAt: agent.archivedAt,
    draftHold: agent.draftHold,
    version: current.version,
    runningVersion,
    pendingApprovals,
    hasConversations: Object.values(conversations).some(Boolean),
    setup: setup?.settingUp ? setup.setup : undefined,
  };
}

/** Spending and activity of this day and month, and what is being worked on now. */
export async function getAgentUsage(id: string) {
  await requireAdmin();
  const [counters, worked, [work]] = await Promise.all([
    db().select().from(usageCounters).where(eq(usageCounters.agentId, id)),
    db().select({ id: runs.id }).from(runs).where(eq(runs.agentId, id)).limit(1),
    db()
      .select({
        count: sql<number>`(count(*) filter (where ${inArray(runs.status, ['queued', 'running'])})
          + (select count(*) from agent_sessions s where s.agent_id = ${id} and s.status = 'awake'))::int`,
        recentFailures: sql<number>`count(*) filter (where ${recentFailure(new Date(Date.now() - 86_400_000))})::int`,
      })
      .from(runs)
      .where(
        and(
          eq(runs.agentId, id),
          inArray(runs.status, ['queued', 'running', 'awaiting_approval', 'failed', 'interrupted']),
        ),
      ),
  ]);
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;
  const emptyUsage = { spendMicros: BigInt(0), requests: 0, outboundActions: 0, xReads: 0 };
  const day =
    counters.find((row) => row.period === 'day' && row.periodStart === today) ?? emptyUsage;
  const month =
    counters.find((row) => row.period === 'month' && row.periodStart === monthStart) ?? emptyUsage;
  return {
    usage: {
      day: {
        spendMicros: day.spendMicros,
        requests: day.requests,
        outboundActions: day.outboundActions,
        xReads: day.xReads,
      },
      month: {
        spendMicros: month.spendMicros,
        requests: month.requests,
        outboundActions: month.outboundActions,
      },
      activeRuns: work?.count ?? 0,
    },
    recentFailures: work?.recentFailures ?? 0,
    /** It did something before it had one ongoing session. */
    worked: worked.length > 0,
  };
}

/** Whether something is going on right now, and when the agent is next due to do something. */
export async function getAgentPulse(id: string) {
  await requireAdmin();
  const [row] = await db().execute<{ busy: boolean; awake: boolean; next_at: string | null }>(sql`
    SELECT
      EXISTS (SELECT 1 FROM simulation_runs WHERE agent_id = ${id}
        AND status IN ('queued', 'running', 'awaiting_approval')) AS busy,
      EXISTS (SELECT 1 FROM agent_sessions
        WHERE agent_id = ${id} AND kind = 'mission' AND status = 'awake') AS awake,
      least(
        (SELECT min(wake_at) FROM agent_sessions WHERE agent_id = ${id} AND kind = 'mission'),
        (SELECT min(next_at) FROM agent_schedules WHERE agent_id = ${id}),
        (SELECT min(j.available_at) FROM outbound_actions o JOIN jobs j ON j.id = o.job_id
          WHERE o.agent_id = ${id} AND o.status = 'queued' AND j.available_at > now())
      ) AS next_at`);
  return {
    busy: Boolean(row?.busy),
    awake: Boolean(row?.awake),
    nextAt: row?.next_at ? new Date(row.next_at) : null,
  };
}
