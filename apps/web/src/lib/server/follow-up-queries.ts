import 'server-only';

import { and, asc, desc, eq, inArray, not, sql } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import {
  channelAction,
  channelActivityActions,
  channelItemHref,
  channelLabel,
} from '@/lib/runtime/channels/registry';
import { mergeFollowUpListViews } from '@/lib/runtime/follow-ups/list';
import { pendingFollowUpStatuses } from '@/lib/runtime/follow-ups/types';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import {
  actionIntents,
  agentActivityEvents,
  emailMessages,
  followUps,
  introductionProposals,
  jobs,
  outboundActions,
  sourceEvents,
} from '@/lib/schema';

const HISTORY_LIMIT = 100;

const followUpColumns = {
  id: followUps.id,
  agentId: followUps.agentId,
  source: followUps.source,
  createdBy: followUps.createdBy,
  subject: followUps.subject,
  note: followUps.note,
  dueAt: followUps.dueAt,
  status: followUps.status,
  attempts: followUps.attempts,
  jobId: followUps.jobId,
  cancelledAt: followUps.cancelledAt,
  cancelledBy: followUps.cancelledBy,
  cancelReason: followUps.cancelReason,
  startedAt: followUps.startedAt,
  finishedAt: followUps.finishedAt,
  outcome: followUps.outcome,
  outcomeKind: followUps.outcomeKind,
  waitForEvent: followUps.waitForEvent,
  channel: followUps.channel,
  createdAt: followUps.createdAt,
  updatedAt: followUps.updatedAt,
  jobStatus: jobs.status,
  jobAvailableAt: jobs.availableAt,
  jobAttempts: jobs.attempts,
} as const;

/**
 * Load follow-ups for the agent History UI. Scheduled rows are always included
 * (no limit); completed/cancelled/failed/skipped history is capped.
 */
export async function listFollowUpsForAgent(agentId: string) {
  await requireAdmin();
  return selectFollowUpsForAgentView(agentId);
}

/** Selection used by the authorized query and integration tests. */
export async function selectFollowUpsForAgentView(agentId: string) {
  const store = db();
  const [scheduled, history] = await Promise.all([
    store
      .select(followUpColumns)
      .from(followUps)
      .leftJoin(jobs, eq(jobs.id, followUps.jobId))
      .where(
        and(eq(followUps.agentId, agentId), inArray(followUps.status, pendingFollowUpStatuses)),
      )
      .orderBy(asc(followUps.dueAt), asc(followUps.createdAt)),
    store
      .select(followUpColumns)
      .from(followUps)
      .leftJoin(jobs, eq(jobs.id, followUps.jobId))
      .where(
        and(
          eq(followUps.agentId, agentId),
          not(inArray(followUps.status, pendingFollowUpStatuses)),
        ),
      )
      .orderBy(desc(followUps.dueAt), desc(followUps.createdAt))
      .limit(HISTORY_LIMIT),
  ]);

  return mergeFollowUpListViews(scheduled, history);
}

export async function listActivityEventsForAgent(agentId: string, limit = 50) {
  await requireAdmin();
  const [events, deliveries] = await Promise.all([
    selectActivityEvents(agentId, limit),
    db()
      .select({
        id: outboundActions.id,
        status: outboundActions.status,
        reason: outboundActions.reason,
        provider: outboundActions.provider,
        providerMessageId: outboundActions.providerMessageId,
        updatedAt: outboundActions.updatedAt,
        runId: actionIntents.runId,
        introductionId: introductionProposals.id,
        actionType: outboundActions.actionType,
      })
      .from(outboundActions)
      .innerJoin(
        actionIntents,
        and(eq(actionIntents.id, outboundActions.intentId), eq(actionIntents.agentId, agentId)),
      )
      .leftJoin(
        introductionProposals,
        and(
          eq(introductionProposals.reviewIntentId, outboundActions.intentId),
          eq(introductionProposals.agentId, outboundActions.agentId),
        ),
      )
      .where(
        and(
          eq(outboundActions.agentId, agentId),
          inArray(outboundActions.actionType, [
            ...channelActivityActions(),
            EMAIL_INTRODUCTION_ACTION,
          ]),
        ),
      )
      .orderBy(desc(outboundActions.updatedAt), desc(outboundActions.id))
      .limit(limit),
  ]);
  return [
    ...events,
    ...deliveries.map((delivery) => {
      const email = delivery.actionType === EMAIL_INTRODUCTION_ACTION;
      const registered = channelAction(delivery.actionType);
      const activity = registered?.action.activity;
      const fixture = delivery.provider && delivery.provider === activity?.fixtureProvider;
      const action = registered?.action.label ?? delivery.actionType;
      const label = email ? 'Email introduction' : fixture ? `Fixture ${action}` : action;
      const link =
        email && delivery.introductionId
          ? { label: 'View introduction', href: `/people/introductions/${delivery.introductionId}` }
          : delivery.runId
            ? {
                label: 'View originating run',
                href: `/agents/${agentId}?run=${delivery.runId}#run-${delivery.runId}`,
              }
            : null;
      const externalHref =
        activity && !fixture && delivery.status === 'sent'
          ? channelItemHref(registered.channel, delivery.providerMessageId)
          : null;
      return {
        id: delivery.id,
        summary: `${label} ${delivery.status}`,
        detail: delivery.providerMessageId
          ? `${email ? 'Resend message ID' : (activity?.providerIdLabel ?? 'Provider ID')} ${delivery.providerMessageId}`
          : delivery.reason,
        createdAt: delivery.updatedAt,
        dueAt: null,
        channel: registered ? channelLabel(registered.channel) : null,
        replyExcerpt: null,
        links: [
          ...(externalHref && activity
            ? [{ label: activity.externalLabel, href: externalHref, external: true }]
            : []),
          ...(link ? [link] : []),
        ],
      };
    }),
  ]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
    .slice(0, limit);
}

async function selectActivityEvents(agentId: string, limit: number) {
  const rows = await db()
    .select({
      id: agentActivityEvents.id,
      kind: agentActivityEvents.kind,
      summary: agentActivityEvents.summary,
      detail: agentActivityEvents.detail,
      createdAt: agentActivityEvents.createdAt,
      channel: followUps.channel,
      dueAt: followUps.dueAt,
      conversationId: followUps.conversationId,
      originatingRunId: followUps.originatingRunId,
      continuationRunId: followUps.continuationRunId,
      draftRunId: followUps.draftRunId,
      approvalIntentId: followUps.approvalIntentId,
      replyEmailId: emailMessages.id,
      replyEmailExcerpt: sql<string | null>`left(${emailMessages.body}, 280)`,
      replyEventExcerpt: sql<string | null>`left(${sourceEvents.text}, 280)`,
      replyEventProvider: sourceEvents.provider,
      replyEventProviderId: sourceEvents.providerEventId,
    })
    .from(agentActivityEvents)
    .leftJoin(
      followUps,
      and(
        eq(followUps.id, agentActivityEvents.followUpId),
        eq(followUps.agentId, agentActivityEvents.agentId),
      ),
    )
    .leftJoin(
      emailMessages,
      and(
        eq(emailMessages.id, followUps.replyEmailId),
        eq(emailMessages.agentId, followUps.agentId),
      ),
    )
    .leftJoin(
      sourceEvents,
      and(eq(sourceEvents.id, followUps.replyEventId), eq(sourceEvents.agentId, followUps.agentId)),
    )
    .where(eq(agentActivityEvents.agentId, agentId))
    .orderBy(desc(agentActivityEvents.createdAt), desc(agentActivityEvents.id))
    .limit(limit);

  const agentUrl = `/agents/${agentId}`;
  return rows.map((row) => {
    const isReply = row.kind === 'follow_up.reply_received';
    const isDraft = row.kind === 'follow_up.draft_ready';
    const replyHref = isReply
      ? channelItemHref(row.replyEventProvider, row.replyEventProviderId)
      : null;
    return {
      id: row.id,
      summary: row.summary,
      detail: row.detail,
      createdAt: row.createdAt,
      dueAt: row.dueAt,
      channel: row.channel ? channelLabel(row.channel) : null,
      replyExcerpt: isReply ? (row.replyEmailExcerpt ?? row.replyEventExcerpt) : null,
      links: [
        ...(replyHref ? [{ label: 'View original reply', href: replyHref, external: true }] : []),
        ...(isReply && row.replyEmailId && row.conversationId
          ? [
              {
                label: 'View reply',
                href: `${agentUrl}?tab=email&emailThread=${encodeURIComponent(row.conversationId)}&emailMessage=${row.replyEmailId}#message-${row.replyEmailId}`,
              },
            ]
          : []),
        ...(isReply && row.continuationRunId
          ? [
              {
                label: 'View continuation',
                href: `${agentUrl}?run=${row.continuationRunId}`,
              },
            ]
          : []),
        ...(isDraft && row.approvalIntentId && row.draftRunId
          ? [
              {
                label: 'View approval',
                href: `/approvals?agent=${agentId}&run=${row.draftRunId}`,
              },
            ]
          : []),
        ...(row.originatingRunId
          ? [
              {
                label: 'View originating run',
                href: `${agentUrl}?run=${row.originatingRunId}`,
              },
            ]
          : []),
      ],
    };
  });
}
