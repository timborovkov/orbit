import 'server-only';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { budgetViolationMessage, parseBudgets } from '@/lib/budgets';
import { db } from '@/lib/db';
import { ACTIVE_CRAWL_STATES } from '@/lib/research';
import { runTitle } from '@/lib/run-status';
import { channelForRun, channelItemHref, channelLabel } from '@/lib/runtime/channels/registry';
import { emailIntroductionReviewFailure } from '@/lib/runtime/email/introduction';
import { openRouterKeySource } from '@/lib/runtime/openrouter-key';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import { isExpiredSimulationRun } from '@/lib/runtime/simulation-watch';
import { environmentTregKey } from '@/lib/runtime/treg/settings';
import { readXThreadContext } from '@/lib/runtime/x/thread-context';
import {
  actionIntents,
  agentMcpConnections,
  agents,
  agentSkills,
  audit,
  configurations,
  controls,
  credentials,
  introductionProposals,
  jobs,
  personIdentities,
  recipientConsents,
  runMemoryEvidence,
  runs,
  sourceEvents,
  templates,
  tregCatalog,
  tregCredentials,
  usageCounters,
  webCrawls,
} from '@/lib/schema';
import { liveBlocker } from '@/lib/server/lifecycle-mutations';
import { startingToolLibrary } from '@/lib/server/starting-tools';
import { assignedCatalog, recentTregActivity } from '@/lib/server/treg-catalog';
import { versionSummaries } from '@/lib/server/version-refs';
import type { TregKeySource, TregWriteReview } from '@/lib/treg';

const tregWriteReview = sql<TregWriteReview | null>`(
  select jsonb_build_object('operation', ${tregCatalog.contract}->>'endpoint',
    'method', ${tregCatalog.contract}->>'method', 'path', ${tregCatalog.contract}->>'path',
    'input', ${actionIntents.payload}->'input') from ${tregCatalog}
  where ${tregCatalog.id} = ${actionIntents.actionType} and ${tregCatalog.contract}->>'effect' = 'write'
)`;

const approvalPostSelection = {
  id: sourceEvents.providerEventId,
  provider: sourceEvents.provider,
  authorId: sourceEvents.authorId,
  authorUsername: sourceEvents.authorUsername,
  authorName: sourceEvents.authorName,
  text: sourceEvents.text,
  thread: sql<unknown>`${sourceEvents.payload}->'discoveryThread'`,
};

const approvalRunId = sql<
  string | null
>`coalesce(${actionIntents.runId}, ${introductionProposals.runId})`;

/** A run names the post it worked on. In a session the action itself names the post. */
const approvalPostJoin = eq(
  sourceEvents.id,
  sql`(
    SELECT e.id FROM source_events e WHERE e.agent_id = ${actionIntents.agentId}
      AND (e.run_id = ${approvalRunId} OR (${actionIntents.sessionId} IS NOT NULL
        AND e.provider = 'x' AND e.provider_event_id = ${actionIntents.payload}->>'postId'))
    ORDER BY e.ingested_at DESC LIMIT 1
  )`,
);

/** The entry in the agent's log that asked for this, itself or through a delegated task. */
const approvalLogEntry = sql<number | null>`(
  SELECT split_part(CASE s.kind WHEN 'mission' THEN ${actionIntents.callKey} ELSE s.parent_call END, ':', 3)::int
  FROM agent_sessions s LEFT JOIN agent_sessions parent ON parent.id = s.parent_id
  WHERE s.id = ${actionIntents.sessionId} AND 'mission' IN (s.kind, parent.kind)
)`;

function describeApprovalPost(
  post: {
    id: string;
    provider: string;
    thread: unknown;
    authorId: string | null;
    authorUsername: string | null;
    authorName: string | null;
    text: string;
  } | null,
) {
  if (!post) return null;
  return {
    channel: channelLabel(post.provider),
    authorId: post.authorId && `${post.provider}:${post.authorId}`,
    author: post.authorUsername ? `@${post.authorUsername}` : post.authorName,
    text: post.text,
    href: channelItemHref(post.provider, post.id),
    thread: readXThreadContext(post.thread),
  };
}

/** Pending reviews across the workspace, or for one agent. */
async function countPendingApprovals(agentId?: string) {
  const [pending] = await db()
    .select({ count: sql<number>`count(*)::int` })
    .from(actionIntents)
    .where(
      and(
        eq(actionIntents.reviewStatus, 'pending'),
        agentId === undefined ? undefined : eq(actionIntents.agentId, agentId),
      ),
    );
  return pending.count;
}

/** Both people's names, because the stored recipients of an introduction can be record ids. */
const introducedNames = sql<
  string[] | null
>`case when ${introductionProposals.id} is not null then json_build_array(${introductionProposals.firstDisclosure}->>'name', ${introductionProposals.secondDisclosure}->>'name') end`;

export async function getPendingApprovalCount(agentId?: string) {
  await requireAdmin();
  return countPendingApprovals(agentId);
}

export async function getGlobalPause() {
  await requireAdmin();
  const [row] = await db()
    .select({ paused: controls.paused })
    .from(controls)
    .where(eq(controls.id, 1))
    .limit(1);
  return { paused: row?.paused ?? true };
}

/** One run of an agent, for external management clients that poll a queued simulation. */
export async function getAgentRun(agentId: string, runId: string) {
  await requireAdmin();
  const [run] = await db()
    .select({
      id: runs.id,
      origin: runs.origin,
      channel: runs.channel,
      status: runs.status,
      input: runs.input,
      result: runs.result,
      configurationId: runs.configurationId,
      deferReason: runs.deferReason,
      createdAt: runs.createdAt,
      finishedAt: runs.finishedAt,
      expiresAt: runs.expiresAt,
    })
    .from(runs)
    .where(and(eq(runs.agentId, agentId), eq(runs.id, runId), ne(runs.origin, 'admin_chat')));
  return run ?? null;
}

export async function getConsoleHeader() {
  const email = await requireAdmin();
  return { email, pendingApprovalCount: await countPendingApprovals() };
}

export async function listAgentOptions() {
  await requireAdmin();
  return db().select({ id: agents.id, name: agents.name }).from(agents).orderBy(asc(agents.name));
}

export async function getOverview() {
  await requireAdmin();
  return { pendingApprovalCount: countPendingApprovals(), data: loadOverviewData() };
}

/**
 * A run that failed in the last day and that History lists. A failed run with a defer
 * reason was postponed, not broken, and History leaves out admin chat and replays.
 */
const recentFailure = (since: Date) =>
  sql`${runs.status} in ('failed', 'interrupted') and ${runs.deferReason} is null and ${runs.origin} not in ('admin_chat', 'replay') and ${runs.createdAt} > ${since.toISOString()}`;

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

/** Whether each channel holds anything to review, across every page of its inbox. */
export async function getInboxPresence(agentId: string) {
  await requireAdmin();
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

export async function getApprovalsInbox(filterAgentId?: string, filterRunId?: string) {
  await requireAdmin();
  const agentFilter = filterAgentId ? eq(actionIntents.agentId, filterAgentId) : undefined;
  const runFilter = filterRunId
    ? or(eq(actionIntents.runId, filterRunId), eq(introductionProposals.runId, filterRunId))
    : undefined;
  const [team, items, pending, pendingTotal, controlRows] = await Promise.all([
    db()
      .select({ id: agents.id, name: agents.name, lifecycle: agents.lifecycle })
      .from(agents)
      .orderBy(asc(agents.name)),
    db()
      .select({
        id: actionIntents.id,
        agentId: actionIntents.agentId,
        agentName: agents.name,
        agentLifecycle: agents.lifecycle,
        runId: approvalRunId,
        logEntry: approvalLogEntry,
        introductionId: introductionProposals.id,
        assignedIntroduction: sql<boolean>`${introductionProposals.secondDisclosure}->>'sourceKind' = 'assignment'`,
        payload: actionIntents.payload,
        actionType: actionIntents.actionType,
        tregWriteReview,
        richDraft: sql<boolean>`coalesce(${actionIntents.payload}->>'richDraft','false')='true'`,
        draft: sql<string | null>`${actionIntents.payload}->>'draft'`,
        subject: sql<string | null>`${actionIntents.payload}->>'subject'`,
        followingAccount: sql<
          string | null
        >`case when ${actionIntents.actionType} in ('x.follow','x.unfollow') then ${actionIntents.payload}->>'username' end`,
        followingEvidence: sql<
          string | null
        >`case when ${actionIntents.actionType} in ('x.follow','x.unfollow') then ${actionIntents.payload}->>'evidence' end`,
        reason: sql<string | null>`${actionIntents.payload}->>'reason'`,
        recipients: actionIntents.recipients,
        introduces: introducedNames,
        sourcePost: approvalPostSelection,
        status: actionIntents.reviewStatus,
        createdAt: actionIntents.createdAt,
        reviewedBy: actionIntents.reviewedBy,
        reviewedAt: actionIntents.reviewedAt,
        reviewExpiresAt: actionIntents.reviewExpiresAt,
        reviewNote: actionIntents.reviewNote,
      })
      .from(actionIntents)
      .innerJoin(agents, eq(agents.id, actionIntents.agentId))
      .leftJoin(introductionProposals, eq(introductionProposals.reviewIntentId, actionIntents.id))
      .leftJoin(sourceEvents, approvalPostJoin)
      .where(and(isNotNull(actionIntents.reviewStatus), agentFilter, runFilter))
      .orderBy(sql`(${actionIntents.reviewStatus} = 'pending') DESC`, desc(actionIntents.createdAt))
      .limit(100),
    db()
      .select({ count: sql<number>`count(*)::int` })
      .from(actionIntents)
      .leftJoin(introductionProposals, eq(introductionProposals.reviewIntentId, actionIntents.id))
      .where(and(eq(actionIntents.reviewStatus, 'pending'), agentFilter, runFilter)),
    countPendingApprovals(),
    db().select({ paused: controls.paused }).from(controls).where(eq(controls.id, 1)).limit(1),
  ]);
  const agentStates = Object.fromEntries(team.map((agent) => [agent.id, agent.lifecycle]));
  return {
    team: team.map(({ id, name }) => ({ id, name })),
    items: await Promise.all(
      items.map(async ({ assignedIntroduction, payload, sourcePost, ...item }) => ({
        ...item,
        dmThreadId:
          item.actionType === 'x_dm.reply' && typeof payload.threadId === 'string'
            ? payload.threadId
            : null,
        sourcePost: item.followingAccount ? null : describeApprovalPost(sourcePost),
        blockedReason:
          assignedIntroduction &&
          item.status === 'pending' &&
          item.actionType === EMAIL_INTRODUCTION_ACTION
            ? await emailIntroductionReviewFailure(db(), { ...item, payload })
            : undefined,
      })),
    ),
    pendingCount: pending[0]?.count ?? 0,
    totalPendingCount: pendingTotal,
    globalPaused: controlRows[0]?.paused ?? true,
    agentStates,
  };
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
export async function getAgentWorkspace(id: string, focusRunId?: string) {
  await requireAdmin();
  const agent = (await db().select().from(agents).where(eq(agents.id, id))).at(0);
  if (!agent) return null;
  const activeCrawl = inArray(webCrawls.status, ACTIVE_CRAWL_STATES);
  // Keep a newly finished crawl visible long enough for an operator to inspect its outcome.
  const recentCrawl = db()
    .select({ runId: webCrawls.runId })
    .from(webCrawls)
    .where(
      and(
        eq(webCrawls.agentId, id),
        or(activeCrawl, gt(webCrawls.finishedAt, sql`now() - interval '10 minutes'`)),
      ),
    )
    .orderBy(desc(activeCrawl), desc(webCrawls.finishedAt))
    .limit(1);
  const [
    [current],
    versions,
    keys,
    tregKeys,
    history,
    reviews,
    consents,
    counters,
    pendingApprovals,
    activeRuns,
    skillRows,
    mcpRows,
    controlRows,
  ] = await Promise.all([
    db()
      .select()
      .from(configurations)
      .where(eq(configurations.agentId, id))
      .orderBy(desc(configurations.version))
      .limit(1),
    versionSummaries(id),
    db()
      .select({ agentId: credentials.agentId })
      .from(credentials)
      .where(eq(credentials.agentId, id)),
    db()
      .select({ id: tregCredentials.agentId })
      .from(tregCredentials)
      .where(eq(tregCredentials.agentId, id)),
    db()
      .select({
        run: runs,
        personId: personIdentities.personId,
        dmThreadId: sql<string | null>`CASE WHEN ${runs.channel} = 'x_dm' THEN (
          SELECT message.thread_id FROM x_dm_messages message
          JOIN x_reply_credentials account
            ON account.agent_id = message.agent_id AND account.user_id = message.account_id
          WHERE message.id = ${runs.id} AND message.agent_id = ${runs.agentId}
        ) END`,
        sourceTitle: runMemoryEvidence.title,
        sourceHref: runMemoryEvidence.href,
        sourceLinkLabel: runMemoryEvidence.linkLabel,
        authorHandle: runMemoryEvidence.author,
        sourceProvider: sourceEvents.provider,
        sourceProviderId: sourceEvents.providerEventId,
        replyRestriction: sql<
          string | null
        >`CASE WHEN ${sourceEvents.payload}->>'kind' = 'own-post-reply'
          THEN ${sourceEvents.payload}->>'replyRestriction' END`,
      })
      .from(runs)
      .leftJoin(
        runMemoryEvidence,
        and(eq(runMemoryEvidence.runId, runs.id), eq(runMemoryEvidence.agentId, runs.agentId)),
      )
      .leftJoin(
        sourceEvents,
        and(eq(sourceEvents.runId, runs.id), eq(sourceEvents.agentId, runs.agentId)),
      )
      .leftJoin(personIdentities, eq(personIdentities.id, runMemoryEvidence.personIdentityId))
      .where(and(eq(runs.agentId, id), ne(runs.origin, 'replay'), ne(runs.origin, 'admin_chat')))
      .orderBy(
        ...(focusRunId ? [desc(sql`${runs.id} = ${focusRunId}::uuid`)] : []),
        desc(sql`coalesce(${runs.id} = (${recentCrawl}), false)`),
        desc(runs.createdAt),
      )
      .limit(50),
    db()
      .select({
        id: actionIntents.id,
        dmThreadId: sql<string | null>`${actionIntents.payload}->>'threadId'`,
        actionType: actionIntents.actionType,
        tregWriteReview,
        richDraft: sql<boolean>`coalesce(${actionIntents.payload}->>'richDraft','false')='true'`,
        draft: sql<string | null>`${actionIntents.payload}->>'draft'`,
        subject: sql<string | null>`${actionIntents.payload}->>'subject'`,
        followingAccount: sql<
          string | null
        >`case when ${actionIntents.actionType} in ('x.follow','x.unfollow') then ${actionIntents.payload}->>'username' end`,
        followingEvidence: sql<
          string | null
        >`case when ${actionIntents.actionType} in ('x.follow','x.unfollow') then ${actionIntents.payload}->>'evidence' end`,
        reason: sql<string | null>`${actionIntents.payload}->>'reason'`,
        recipients: actionIntents.recipients,
        introduces: introducedNames,
        sourcePost: approvalPostSelection,
        status: actionIntents.reviewStatus,
        createdAt: actionIntents.createdAt,
        reviewedBy: actionIntents.reviewedBy,
        introductionId: introductionProposals.id,
      })
      .from(actionIntents)
      .leftJoin(introductionProposals, eq(introductionProposals.reviewIntentId, actionIntents.id))
      .leftJoin(sourceEvents, approvalPostJoin)
      .where(and(eq(actionIntents.agentId, id), isNotNull(actionIntents.reviewStatus)))
      .orderBy(sql`(${actionIntents.reviewStatus} = 'pending') DESC`, desc(actionIntents.createdAt))
      .limit(50),
    db()
      .select({
        recipient: recipientConsents.recipient,
        scope: recipientConsents.scope,
        evidence: recipientConsents.evidence,
        granted: recipientConsents.granted,
      })
      .from(recipientConsents)
      .where(and(eq(recipientConsents.agentId, id), isNull(recipientConsents.introductionId)))
      .orderBy(desc(recipientConsents.updatedAt))
      .limit(50),
    db().select().from(usageCounters).where(eq(usageCounters.agentId, id)),
    countPendingApprovals(),
    db()
      .select({
        count: sql<number>`(count(*) filter (where ${inArray(runs.status, ['queued', 'running', 'awaiting_approval'])})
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
    db()
      .select({ skillId: agentSkills.skillId })
      .from(agentSkills)
      .where(eq(agentSkills.agentId, id)),
    db()
      .select({
        connectionId: agentMcpConnections.connectionId,
        toolNames: agentMcpConnections.toolNames,
      })
      .from(agentMcpConnections)
      .where(eq(agentMcpConnections.agentId, id)),
    db()
      .select({ paused: controls.paused, approvalTools: controls.approvalTools })
      .from(controls)
      .where(eq(controls.id, 1))
      .limit(1),
  ]);

  if (!current) return null;
  const jobIds = history.map(({ run }) => run.jobId).filter((jobId): jobId is string => !!jobId);
  const linkedJobs = jobIds.length
    ? await db().select().from(jobs).where(inArray(jobs.id, jobIds))
    : [];
  const jobsById = new Map(linkedJobs.map((job) => [job.id, job]));
  const describeRun = ({
    run,
    personId,
    dmThreadId,
    sourceTitle,
    sourceHref,
    sourceLinkLabel,
    authorHandle,
    sourceProvider,
    sourceProviderId,
    replyRestriction,
  }: (typeof history)[number]) => {
    // awaiting_approval waits on reviewExpiresAt, not the execution deadline.
    const expired = isExpiredSimulationRun(run);
    const deferred = Boolean(run.deferReason) && (run.status === 'failed' || expired);
    return {
      ...run,
      personId,
      replyRestriction,
      sourceTitle: runTitle(
        sourceTitle || (run.channel === 'x_dm' ? 'Private message' : run.input),
      ),
      authorHandle,
      sourceHref: dmThreadId
        ? `/agents/${id}?tab=x-dms&dmThread=${dmThreadId}`
        : sourceHref?.endsWith(`#run-${run.id}`)
          ? null
          : sourceHref,
      sourceLinkLabel: dmThreadId ? 'View X DM thread' : sourceLinkLabel,
      externalSourceHref: channelItemHref(sourceProvider, sourceProviderId),
      channelName: channelForRun(run)?.label ?? run.channel ?? 'Try-out',
      preferDraftAnswer: channelForRun(run)?.run.mode === 'draft',
      deferReason: run.deferReason ?? (expired ? budgetViolationMessage('run-deadline') : null),
      interrupted: expired || run.status === 'interrupted',
      displayStatus: expired
        ? ('interrupted' as const)
        : deferred
          ? ('deferred' as const)
          : run.status,
      job: run.jobId ? (jobsById.get(run.jobId) ?? null) : null,
    };
  };
  const viewedHistory = history.map(describeRun);
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;
  const emptyUsage = { spendMicros: BigInt(0), requests: 0, outboundActions: 0, xReads: 0 };
  const day =
    counters.find((row) => row.period === 'day' && row.periodStart === today) ?? emptyUsage;
  const month =
    counters.find((row) => row.period === 'month' && row.periodStart === monthStart) ?? emptyUsage;
  const tregKeySource: TregKeySource = tregKeys.length
    ? 'agent'
    : environmentTregKey(process.env.TREG_API_KEY)
      ? 'environment'
      : 'missing';
  const hasAgentCredential = keys.length > 0;
  const blocker = agent.lifecycle === 'live' ? null : await liveBlocker(db(), id);
  return {
    agent: { ...agent, budgets: parseBudgets(agent.budgets) },
    versions,
    hasAgentCredential,
    tregKeySource,
    keySource: openRouterKeySource(hasAgentCredential),
    history: viewedHistory,
    reviews: reviews.map(({ sourcePost, ...review }) => ({
      ...review,
      sourcePost: review.followingAccount ? null : describeApprovalPost(sourcePost),
    })),
    pendingApprovalCount: pendingApprovals,
    globalPaused: controlRows[0]?.paused ?? true,
    workspaceApprovalTools: controlRows[0]?.approvalTools ?? [],
    consents,
    current,
    skillIds: skillRows.map((row) => row.skillId),
    tregActivity: await recentTregActivity(agent.id),
    tregGrants: await assignedCatalog(agent.enabledTools),
    mcpSelections: mcpRows,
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
      activeRuns: activeRuns[0]?.count ?? 0,
    },
    recentFailures: activeRuns[0]?.recentFailures ?? 0,
    liveBlocker: blocker,
  };
}
