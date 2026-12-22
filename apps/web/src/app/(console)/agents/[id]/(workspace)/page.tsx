import Link from 'next/link';
import { notFound } from 'next/navigation';

import { CircleCheck } from 'lucide-react';

import { AgentComposer } from '@/app/agent-composer';
import { AgentNow } from '@/app/agent-now';
import { AgentRefresh } from '@/app/agent-refresh';
import { type AgentRoutine, agentRoutines, problemHref } from '@/app/agent-routines';
import { AgentSetupPanel } from '@/app/agent-setup-panel';
import { type Attention, AttentionRow } from '@/app/attention-row';
import { DecisionList } from '@/app/decision-list';
import { Clock } from '@/app/moment';
import { OpenTarget } from '@/app/open-target';
import { SendingNotice } from '@/app/sending-notice';
import { UpNext } from '@/app/up-next';
import { Group } from '@/components/group';
import { MarkdownText } from '@/components/markdown-text';
import { agentLinks } from '@/lib/agent-links';
import { formatCapDollars, formatSpendDollars } from '@/lib/budget-money';
import type { AgentBudgets } from '@/lib/budgets';
import type { FormValues } from '@/lib/form-values';
import type { LifecycleState } from '@/lib/lifecycle';
import { agentTimeZone } from '@/lib/runtime/agent-clock';
import { getRoutineInput } from '@/lib/server/ability-queries';
import { getAgent, getAgentKey, getAgentSetup, getAgentUsage } from '@/lib/server/agent-queries';
import { getPendingApprovalCount, listAgentReviews } from '@/lib/server/approval-queries';
import { countFailedDocuments } from '@/lib/server/knowledge-queries';
import type { Mission } from '@/lib/server/mission';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';

/** What saving the brief replaces as a whole. */
const briefFields = [
  'name',
  'role',
  'personality',
  'mission',
  'instructions',
  'engagementCriteria',
] as const;

/** More than this is quicker to decide on the page made for it. */
const decisionsShown = 5;

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** What stops the agent, or what it could not do, each with the place to repair it. */
function problems({
  id,
  connected,
  xAccount,
  lastError,
  recentFailures,
  failedKnowledge,
  routines,
}: {
  id: string;
  /** It has an AI model, or its setup steps already ask for one. */
  connected: boolean;
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>;
  /** Why its last step failed, until a later one works. */
  lastError: string | null;
  recentFailures: number;
  failedKnowledge: number;
  routines: AgentRoutine[];
}): Attention[] {
  const items: (Attention | false)[] = [
    !connected && {
      id: 'model',
      text: 'No AI model is connected, so it cannot work',
      action: 'Connect a model',
      href: agentLinks.settings(id, 'model'),
    },
    xAccount.connectionHealth === 'Reconnect required' && {
      id: 'x',
      text: `It lost its X account @${xAccount.connection?.username}`,
      action: 'Reconnect',
      href: agentLinks.abilities(id, 'x'),
    },
    // One missing thing often blocks several activities, and one page fixes them all.
    ...(xAccount.connection?.revokedAt
      ? []
      : [
          ...Map.groupBy(
            routines.filter((entry) => entry.state.problem),
            (entry) => entry.state.problem,
          ).values(),
        ].map((blocked) => ({
          id: `routine-${blocked[0].routine.id}`,
          text: `${blocked.map(({ state }) => `“${state.title}”`).join(' and ')} cannot work fully. ${blocked[0].state.problem}`,
          action: 'Fix',
          href: problemHref(id, blocked[0]),
        }))),
    lastError !== null && {
      id: 'problem',
      text: `Its last step failed and it will try again. ${lastError}`,
      action: 'See what it did',
      href: agentLinks.activity(id),
    },
    recentFailures > 0 && {
      id: 'failures',
      text: `${plural(recentFailures, 'piece of work', 'pieces of work')} failed in the last 24 hours`,
      action: 'See what happened',
      href: agentLinks.history(id),
    },
    failedKnowledge > 0 && {
      id: 'knowledge',
      text: `${plural(failedKnowledge, 'knowledge document', 'knowledge documents')} could not be read`,
      action: 'Open knowledge',
      href: agentLinks.brief(id, 'knowledge'),
    },
  ];
  return items.filter((item): item is Attention => item !== false);
}

/** What the agent does at this moment and what it intends, in its own words. */
function Now({
  id,
  lifecycle,
  mission,
}: {
  id: string;
  lifecycle: LifecycleState;
  mission: Mission | null;
}) {
  return (
    <Group
      title="Now"
      action={
        <Link className="text-action" href={agentLinks.activity(id)}>
          See what it did
        </Link>
      }
    >
      <div className="agent-now">
        <p className="agent-now-line">
          <AgentNow lifecycle={lifecycle} work={mission} />
        </p>
        {mission?.plan && (
          <div className="agent-plan">
            <h3>Its plan</h3>
            <MarkdownText>{mission.plan}</MarkdownText>
          </div>
        )}
      </div>
      {mission?.notes && (
        <details className="agent-notes">
          <summary>Its notes</summary>
          <div className="agent-plan">
            <MarkdownText>{mission.notes}</MarkdownText>
          </div>
        </details>
      )}
    </Group>
  );
}

const spent = (micros: bigint, capCents: number | null) =>
  `${formatSpendDollars(micros)}${capCents === null ? '' : ` of ${formatCapDollars(capCents)}`}`;

/** Spending in one line. The limits themselves are set on Settings. */
function Spending({
  id,
  usage: { day, month },
  budgets,
}: {
  id: string;
  usage: Awaited<ReturnType<typeof getAgentUsage>>['usage'];
  budgets: AgentBudgets;
}) {
  const cap = budgets.dailySpendCents;
  return (
    <Link className="spending-line" href={agentLinks.settings(id, 'spending')}>
      <span>
        Spent <strong>{spent(day.spendMicros, cap)}</strong> today
      </span>
      {cap !== null && cap > 0 && (
        <meter
          aria-label="Share of today’s spending limit"
          min={0}
          max={cap}
          value={Math.min(Number(day.spendMicros) / 10_000, cap)}
        />
      )}
      <span>{spent(month.spendMicros, budgets.monthlySpendCents)} this month</span>
      <span>{day.outboundActions} sent today</span>
    </Link>
  );
}

/** Today: what needs the administrator, what the agent is doing and what comes next. */
export default async function AgentTodayPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const view = await getAgent(id);
  if (!view) notFound();
  const { agent, current, globalPaused } = view;
  const now = new Date();
  const [
    { mailbox, emailConfigured, routines },
    setup,
    { keySource },
    { usage, recentFailures, worked },
    reviews,
    pendingCount,
    failedKnowledge,
  ] = await Promise.all([
    getRoutineInput(view, now),
    getAgentSetup(id),
    getAgentKey(id),
    getAgentUsage(id),
    listAgentReviews(id),
    getPendingApprovalCount(id),
    countFailedDocuments(id),
  ]);
  const { board, xAccount } = routines;
  const settingUp = Boolean(setup?.settingUp);
  // A new agent has nothing to report, so its setup steps are the whole page.
  const fresh = settingUp && !worked && !board.mission;
  const waiting = reviews.filter(({ status }) => status === 'pending').slice(0, decisionsShown);
  const broken = problems({
    id,
    connected: settingUp || keySource !== 'none',
    xAccount,
    lastError: board.mission?.lastError ?? null,
    recentFailures,
    failedKnowledge,
    routines: agentRoutines(routines),
  });
  const brief: FormValues = [
    ['section', 'brief'],
    ['agentId', id],
    ['version', String(current.version)],
    ...briefFields.map((name): [string, string] => [name, current.config[name] ?? '']),
  ];
  return (
    <Clock now={now.toISOString()}>
      <div className="today">
        {setup?.settingUp && (
          <AgentSetupPanel
            agentId={id}
            agentName={agent.name}
            setup={setup.setup}
            brief={brief}
            emailConfigured={emailConfigured}
            emailAddress={mailbox?.enabled ? mailbox.address : undefined}
            liveBlocker={setup.liveBlocker}
          />
        )}
        {globalPaused && !fresh && <SendingNotice />}
        {!fresh && agent.lifecycle !== 'stopped' && (
          <AgentComposer
            agentId={id}
            name={agent.name}
            mode={
              agent.lifecycle === 'paused'
                ? 'paused'
                : keySource === 'none'
                  ? 'unconnected'
                  : 'chat'
            }
          />
        )}
        {(!fresh || waiting.length > 0 || broken.length > 0) && (
          <Group
            id="needs-you"
            title="Needs you"
            action={
              pendingCount > waiting.length && (
                <Link className="text-action" href={`/approvals?agent=${id}`}>
                  See all {pendingCount} requests
                </Link>
              )
            }
          >
            {waiting.length > 0 && <DecisionList items={waiting} globalPaused={globalPaused} />}
            {broken.map(({ id: key, ...problem }) => (
              <AttentionRow key={key} {...problem} />
            ))}
            {!waiting.length && !broken.length && (
              <p className="all-clear">
                <CircleCheck aria-hidden="true" size={16} />
                Nothing needs you right now.
              </p>
            )}
          </Group>
        )}
        {!fresh && (
          <>
            <Now id={id} lifecycle={agent.lifecycle} mission={board.mission} />
            <UpNext
              agentId={id}
              agentName={agent.name}
              timeZone={agentTimeZone(current.config)}
              schedules={board.schedules}
              delayed={board.delayed}
              lifecycle={agent.lifecycle}
            />
            <Spending id={id} usage={usage} budgets={agent.budgets} />
          </>
        )}
      </div>
      <AgentRefresh id={id} lifecycle={agent.lifecycle} />
      <OpenTarget />
    </Clock>
  );
}
