import 'server-only';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';

import {
  actionOutcome,
  activityFeed,
  describeAction,
  type FeedItem,
  type FeedLink,
} from '@/lib/activity-feed';
import { agentLinks } from '@/lib/agent-links';
import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { channelAction, channelItemHref, channelLabel } from '@/lib/runtime/channels/registry';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import { publicationRates } from '@/lib/runtime/routines/metrics';
import { X_PROVIDER } from '@/lib/runtime/x/types';
import {
  actionIntents,
  agentActivityEvents,
  emailMessages,
  followUps,
  introductionProposals,
  outboundActions,
  publicationMetrics,
  runs,
  sourceEvents,
} from '@/lib/schema';
import { actionLogEntry } from '@/lib/server/action-log-entry';
import {
  getMissionView,
  type SessionLogAction,
  type SessionLogEvent,
} from '@/lib/server/session-queries';

const SENT_PER_PAGE = 40;

/** Handles for the accounts that actions name by id only. */
async function accountNames(agentId: string, recipients: string[]) {
  const ids = [...new Set(recipients.filter((one) => /^(x:)?\d+$/.test(one)))].map((one) =>
    one.replace('x:', ''),
  );
  if (!ids.length) return new Map<string, string>();
  const list = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  const rows = await db().execute<{ id: string; name: string }>(sql`
    SELECT author_id AS id, max(author_username) AS name FROM source_events
      WHERE agent_id = ${agentId} AND provider = ${X_PROVIDER} AND author_username IS NOT NULL
        AND author_id IN (${list}) GROUP BY author_id
    UNION
    SELECT peer_id, max(peer_handle) FROM x_dm_threads
      WHERE agent_id = ${agentId} AND peer_handle IS NOT NULL AND peer_id IN (${list}) GROUP BY peer_id`);
  return new Map(
    rows.flatMap(({ id, name }) => [
      [id, `@${name}`],
      [`x:${id}`, `@${name}`],
    ]),
  );
}

function eventLinks(agentId: string, { type, thread, message, post }: SessionLogEvent): FeedLink[] {
  if (type === 'email.received' && thread)
    return [
      { label: 'Open the conversation', href: agentLinks.email(agentId, { thread, message }) },
    ];
  if (thread)
    return [{ label: 'Open the conversation', href: agentLinks.dms(agentId, { thread }) }];
  const href = post && channelItemHref(X_PROVIDER, post);
  return href ? [{ label: 'See it on X', href, external: true }] : [];
}

function externalLink(type: string, provider: string | null, deliveredId: string | null) {
  const found = channelAction(type);
  const activity = found?.action.activity;
  if (!found || !activity || (provider && provider === activity.fixtureProvider)) return [];
  const href = channelItemHref(found.channel, deliveredId);
  return href ? [{ label: activity.externalLabel, href, external: true }] : [];
}

function actionLinks(
  agentId: string,
  { id, type, payload, review, delivery, deliveredId }: SessionLogAction,
): FeedLink[] {
  const thread = typeof payload.threadId === 'string' ? payload.threadId : undefined;
  const open =
    thread && type === 'email.send'
      ? agentLinks.email(agentId, { thread })
      : thread && type === 'x_dm.reply'
        ? agentLinks.dms(agentId, { thread, intent: id })
        : null;
  return [
    ...(open ? [{ label: 'Open the conversation', href: open }] : []),
    ...(review === 'pending' && type !== 'x_dm.reply'
      ? [{ label: 'Decide in Approvals', href: `/approvals?agent=${agentId}` }]
      : []),
    ...(delivery === 'sent' ? externalLink(type, null, deliveredId) : []),
  ];
}

/** The agent's log, newest first, a page at a time. */
export async function getActivityFeed(
  { id: agentId, name: agentName }: { id: string; name: string },
  page: { before?: number; conversations?: boolean } = {},
) {
  const mission = await getMissionView(agentId, page);
  if (!mission) return { items: [], preview: '', older: undefined };
  const actions = mission.entries.flatMap((entry) =>
    entry.kind === 'assistant' ? entry.calls.flatMap(({ action }) => action ?? []) : [],
  );
  const names = await accountNames(
    agentId,
    actions.flatMap(({ recipients }) => recipients),
  );
  const newest = page.before === undefined;
  const entries = [...mission.entries];
  // What waits to be read belongs after the newest entry only.
  if (newest && mission.waiting.length)
    entries.push({
      seq: (entries.at(-1)?.seq ?? 0) + 1,
      at: mission.waiting[0].at,
      kind: 'events',
      events: mission.waiting,
    });
  const items = activityFeed(entries, {
    agentName,
    names,
    eventLinks: (event) => eventLinks(agentId, event),
    actionLinks: (action) => actionLinks(agentId, action),
  });
  const waiting = new Set(mission.waiting.map(({ id }) => id));
  return {
    items: items
      .filter((item) => !page.conversations || !item.turns)
      .map((item): FeedItem =>
        waiting.has(item.id)
          ? { ...item, outcome: { label: 'Not read yet', tone: 'attention' } }
          : item,
      ),
    preview: newest ? mission.preview : '',
    older: mission.hasEarlier ? mission.entries.at(0)?.seq : undefined,
  };
}

const count = new Intl.NumberFormat('en');
const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });

/** How a post did, in one line for each time it was looked at. */
function measured(sentAt: Date | null, metric: typeof publicationMetrics.$inferSelect) {
  const hours = sentAt
    ? (metric.observedAt.getTime() - sentAt.getTime()) / 3600_000
    : metric.hoursAfterPost;
  const { engagementRate, replyRate } = publicationRates(metric);
  return [
    `${count.format(Math.round(hours * 10) / 10)} h after posting`,
    metric.impressions === null ? 'views unknown' : `${count.format(metric.impressions)} views`,
    metric.replies === null ? '' : `${count.format(metric.replies)} replies`,
    engagementRate === null ? '' : `${percent.format(engagementRate)} engagement`,
    replyRate === null ? '' : `${percent.format(replyRate)} reply rate`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Everything that left Orbit for this agent or was about to, newest first. */
export async function getSentFeed(agentId: string, page = 1) {
  await requireAdmin();
  const rows = await db()
    .select({
      id: outboundActions.id,
      type: outboundActions.actionType,
      status: outboundActions.status,
      reason: outboundActions.reason,
      provider: outboundActions.provider,
      deliveredId: outboundActions.providerMessageId,
      body: outboundActions.body,
      threadPostIds: outboundActions.threadPostIds,
      updatedAt: outboundActions.updatedAt,
      completedAt: outboundActions.completedAt,
      recipients: actionIntents.recipients,
      payload: actionIntents.payload,
      runId: actionIntents.runId,
      logEntry: actionLogEntry,
      introductionId: introductionProposals.id,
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
    .where(eq(outboundActions.agentId, agentId))
    .orderBy(desc(outboundActions.updatedAt), desc(outboundActions.id))
    .offset((page - 1) * SENT_PER_PAGE)
    .limit(SENT_PER_PAGE + 1);
  const shown = rows.slice(0, SENT_PER_PAGE);
  const [names, metrics] = await Promise.all([
    accountNames(
      agentId,
      shown.flatMap(({ recipients }) => recipients),
    ),
    shown.length
      ? db()
          .select()
          .from(publicationMetrics)
          .where(
            inArray(
              publicationMetrics.outboundId,
              shown.map(({ id }) => id),
            ),
          )
          .orderBy(publicationMetrics.hoursAfterPost)
      : [],
  ]);
  const items = shown.map((row): FeedItem => {
    const described = describeAction(row, names);
    const activity = channelAction(row.type)?.action.activity;
    const origin = agentLinks.origin(agentId, row);
    const outcome = actionOutcome({
      decision: 'allow',
      review: null,
      delivery: row.status,
      deliveryReason: row.reason,
    });
    return {
      id: row.id,
      at: row.updatedAt.toISOString(),
      ...described,
      text: row.body || described.text,
      outcome,
      measures: metrics
        .filter(({ outboundId }) => outboundId === row.id)
        .map((metric) => measured(row.completedAt, metric)),
      notes: outcome.tone === 'problem' && row.reason ? [row.reason] : [],
      links: [
        ...(row.status === 'sent' ? externalLink(row.type, row.provider, row.deliveredId) : []),
        ...row.threadPostIds.map((post, index) => ({
          label: `Post ${index + 1} of the thread`,
          href: channelItemHref(X_PROVIDER, post) ?? '',
          external: true,
        })),
        ...(row.type === EMAIL_INTRODUCTION_ACTION && row.introductionId
          ? [{ label: 'View introduction', href: `/people/introductions/${row.introductionId}` }]
          : origin
            ? [{ label: 'See how it got here', href: origin }]
            : []),
      ].filter(({ href }) => href),
      details: [
        ...(row.deliveredId
          ? [{ label: activity?.providerIdLabel ?? 'Message ID', text: row.deliveredId }]
          : []),
        ...(row.provider ? [{ label: 'Sent through', text: row.provider }] : []),
      ],
    };
  });
  return { items, more: rows.length > SENT_PER_PAGE };
}

/** Which other records of its work an agent has. */
export async function getActivityExtras(agentId: string) {
  await requireAdmin();
  const [row] = await db().execute<{ older: boolean; follows: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM ${runs} WHERE agent_id = ${agentId}) AS older,
      EXISTS (SELECT 1 FROM x_reply_credentials
        WHERE agent_id = ${agentId} AND revoked_at IS NULL) AS follows`);
  return { older: Boolean(row?.older), follows: Boolean(row?.follows) };
}

/** Reminders and follow-ups from before the agent had an ongoing log. */
export async function listFollowUpEvents(agentId: string, limit = 50) {
  await requireAdmin();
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
                href: agentLinks.email(agentId, {
                  thread: row.conversationId,
                  message: row.replyEmailId,
                }),
              },
            ]
          : []),
        ...(isReply && row.continuationRunId
          ? [
              {
                label: 'View continuation',
                href: agentLinks.run(agentId, row.continuationRunId),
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
                label: 'See how it got here',
                href: agentLinks.run(agentId, row.originatingRunId),
              },
            ]
          : []),
      ],
    };
  });
}
