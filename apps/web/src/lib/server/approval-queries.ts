import 'server-only';

import { and, asc, desc, eq, isNotNull, or, sql } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { channelItemHref, channelLabel } from '@/lib/runtime/channels/registry';
import { emailIntroductionReviewFailure } from '@/lib/runtime/email/introduction';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import { readXThreadContext } from '@/lib/runtime/x/thread-context';
import {
  actionIntents,
  agents,
  controls,
  introductionProposals,
  sourceEvents,
  tregCatalog,
} from '@/lib/schema';
import { actionLogEntry } from '@/lib/server/action-log-entry';
import type { TregWriteReview } from '@/lib/treg';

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
export async function getPendingApprovalCount(agentId?: string) {
  await requireAdmin();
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
        logEntry: actionLogEntry,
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
    getPendingApprovalCount(),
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

/** What one agent asked for, waiting requests first. */
export async function listAgentReviews(id: string) {
  await requireAdmin();
  const reviews = await db()
    .select({
      id: actionIntents.id,
      dmThreadId: sql<string | null>`${actionIntents.payload}->>'threadId'`,
      runId: actionIntents.runId,
      logEntry: actionLogEntry,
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
    .limit(50);
  return reviews.map(({ sourcePost, ...review }) => ({
    ...review,
    sourcePost: review.followingAccount ? null : describeApprovalPost(sourcePost),
  }));
}
export type AgentReview = Awaited<ReturnType<typeof listAgentReviews>>[number];
