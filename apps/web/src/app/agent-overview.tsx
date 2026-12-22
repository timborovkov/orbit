import type { ReactNode } from 'react';

import Link from 'next/link';

import { ArrowRight, CircleCheck } from 'lucide-react';

import { AgentPlan } from '@/app/agent-plan';
import { type AgentRoutine, problemHref } from '@/app/agent-routines';
import type { BudgetUsageView } from '@/app/budget-settings';
import { Moment } from '@/app/moment';
import { RoutineLinks } from '@/app/routine-links';
import { agentLinks } from '@/lib/agent-links';
import { formatCapDollars, formatSpendDollars } from '@/lib/budget-money';
import type { AgentBudgets } from '@/lib/budgets';
import { canAcceptBackgroundWork, type LifecycleState } from '@/lib/lifecycle';
import type { OpenRouterKeySource } from '@/lib/runtime/openrouter-key';
import type { RoutineBoard } from '@/lib/server/routine-board';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';
import { plainTextSnippet } from '@/lib/text/plain-snippet';

const lifecycleSummary: Record<LifecycleState, string> = {
  shadow: 'It reads, decides and drafts as it would for real. Nothing is sent.',
  live: 'It is working and can send wherever you allowed it to.',
  paused: 'It does nothing and sends nothing. It continues where it was when you resume it.',
  stopped: 'Waiting work was cancelled and nothing is sent.',
};

const lifecycleTitle: Record<LifecycleState, string> = {
  shadow: 'is practising',
  live: 'is live',
  paused: 'is paused',
  stopped: 'is stopped',
};

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

type XAccount = Awaited<ReturnType<typeof getXReplyConnection>>;
interface AttentionItem {
  id: string;
  text: string;
  action: string;
  href: string;
}

function attentionItems({
  id: agentId,
  pendingApprovals,
  keySource,
  xAccount,
  problem,
  recentFailures,
  failedKnowledge,
  settingUp,
  routines,
}: {
  id: string;
  pendingApprovals: number;
  keySource: OpenRouterKeySource;
  xAccount: XAccount;
  /** Why its last step failed, until a later one works. */
  problem: string | null;
  recentFailures: number;
  failedKnowledge: number;
  /** The setup steps already ask for what is missing. */
  settingUp: boolean;
  routines: AgentRoutine[];
}) {
  const items: (AttentionItem | false)[] = [
    pendingApprovals > 0 && {
      id: 'approvals',
      text: `${plural(pendingApprovals, 'request is', 'requests are')} waiting for your yes or no`,
      action: 'Review',
      href: agentLinks.today(agentId, 'needs-you'),
    },
    keySource === 'none' &&
      !settingUp && {
        id: 'model',
        text: 'No AI model is connected, so it cannot work',
        action: 'Connect a model',
        href: agentLinks.settings(agentId, 'model'),
      },
    xAccount.connectionHealth === 'Reconnect required' && {
      id: 'x',
      text: `The X account @${xAccount.connection?.username} needs to be reconnected`,
      action: 'Reconnect',
      href: agentLinks.abilities(agentId, 'x'),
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
          href: problemHref(agentId, blocked[0]),
        }))),
    problem !== null && {
      id: 'problem',
      text: `Its last step failed and it will try again. ${problem}`,
      action: 'See what it did',
      href: agentLinks.activity(agentId),
    },
    recentFailures > 0 && {
      id: 'failures',
      text: `${plural(recentFailures, 'piece of work', 'pieces of work')} failed in the last 24 hours`,
      action: 'See what happened',
      href: agentLinks.history(agentId),
    },
    failedKnowledge > 0 && {
      id: 'knowledge',
      text: `${plural(failedKnowledge, 'knowledge document', 'knowledge documents')} could not be processed`,
      action: 'Open knowledge',
      href: agentLinks.brief(agentId, 'knowledge'),
    },
  ];
  return items.filter((item): item is AttentionItem => item !== false);
}

function StatusPanel({
  name,
  lifecycle,
  globalPaused,
}: {
  name: string;
  lifecycle: LifecycleState;
  globalPaused: boolean;
}) {
  return (
    <section className="agent-status surface" aria-labelledby="agent-status-heading">
      <div className="agent-status-copy">
        <h2 id="agent-status-heading">
          {name} {lifecycleTitle[lifecycle]}
        </h2>
        <p className="muted">{lifecycleSummary[lifecycle]}</p>
        {globalPaused && (
          <p className="agent-status-note" role="status">
            Sending is switched off for every agent. <Link href="/#sending">Turn it back on</Link>
          </p>
        )}
      </div>
    </section>
  );
}

function AttentionPanel({ items }: { items: AttentionItem[] }) {
  return (
    <section className="surface" aria-labelledby="agent-attention-heading">
      <div className="panel-heading">
        <h2 id="agent-attention-heading">Needs you</h2>
      </div>
      {items.length ? (
        <ul className="attention-list" role="list">
          {items.map((item) => (
            <li key={item.id}>
              <span>{item.text}</span>
              <Link className="text-action" href={item.href}>
                {item.action}
                <ArrowRight aria-hidden="true" size={14} />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="panel-body attention-clear">
          <CircleCheck aria-hidden="true" size={16} />
          Nothing is waiting on you.
        </p>
      )}
    </section>
  );
}

interface UpNextItem {
  id: string;
  at: Date;
  text: string;
  detail: string;
  href: string;
}

const firstLine = (text: string) => plainTextSnippet(text, 90);

/** What happens at a known time. When the agent itself wakes is part of its plan. */
function upNext(id: string, board: RoutineBoard): UpNextItem[] {
  return [
    ...board.schedules.map((schedule) => ({
      id: schedule.id,
      at: schedule.nextAt,
      text: firstLine(schedule.text),
      detail: schedule.owner === 'administrator' ? 'Your reminder' : 'Its own reminder',
      href: agentLinks.today(id, 'reminders'),
    })),
    ...board.delayed.map((action) => ({
      id: action.id,
      at: action.at,
      text: action.text,
      detail: 'Written, and waits for its time',
      href: agentLinks.ability(id, action.routine),
    })),
  ]
    .toSorted((a, b) => a.at.getTime() - b.at.getTime())
    .slice(0, 5);
}

function UpNextPanel({ items, working }: { items: UpNextItem[]; working: boolean }) {
  return (
    <section className="surface" aria-labelledby="agent-next-heading">
      <div className="panel-heading">
        <h2 id="agent-next-heading">Up next</h2>
      </div>
      {working && items.length ? (
        <ol className="up-next">
          {items.map((item) => (
            <li key={item.id}>
              <Link href={item.href}>
                <Moment at={item.at.toISOString()} />
                <span>
                  <strong>{item.text}</strong>
                  <small>{item.detail}</small>
                </span>
              </Link>
            </li>
          ))}
        </ol>
      ) : (
        <p className="panel-body muted">
          {working
            ? 'No reminders are set. It still answers what comes in.'
            : 'Nothing happens until you resume it.'}
        </p>
      )}
    </section>
  );
}

function RoutinesPanel({
  id,
  version,
  runningVersion,
  routines,
}: {
  id: string;
  version: number;
  runningVersion?: number;
  routines: AgentRoutine[];
}) {
  const active = routines.filter(({ tone }) => tone !== 'off');
  const off = routines.length - active.length;
  return (
    <section className="surface" aria-labelledby="agent-routines-heading">
      <div className="panel-heading">
        <h2 id="agent-routines-heading">Routines</h2>
        <Link className="text-action" href={agentLinks.abilities(id)}>
          Change
          <span className="sr-only"> routines</span>
        </Link>
      </div>
      {runningVersion && runningVersion !== version && (
        // Routine states come from the saved settings, which the agent picks up on activation.
        <p className="panel-body muted">
          As saved in version {version}. The agent still runs version {runningVersion}.
        </p>
      )}
      <RoutineLinks agentId={id} routines={active} />
      {off > 0 && (
        <p className="routines-off muted">
          {active.length ? `${off} more ${off === 1 ? 'is' : 'are'} off.` : 'All of them are off.'}
        </p>
      )}
    </section>
  );
}

function spendLine(micros: bigint, capCents: number | null) {
  const spent = formatSpendDollars(micros);
  return capCents === null ? `${spent} · no limit` : `${spent} of ${formatCapDollars(capCents)}`;
}

function UsagePanel({
  id,
  usage,
  budgets,
}: {
  id: string;
  usage: BudgetUsageView;
  budgets: AgentBudgets;
}) {
  const facts = [
    ['Spent today', spendLine(usage.day.spendMicros, budgets.dailySpendCents)],
    ['Spent this month', spendLine(usage.month.spendMicros, budgets.monthlySpendCents)],
    ['Messages and posts sent today', String(usage.day.outboundActions)],
    ['Working on now', String(usage.activeRuns)],
  ];
  return (
    <section className="surface" aria-labelledby="agent-usage-heading">
      <div className="panel-heading">
        <h2 id="agent-usage-heading">Today</h2>
        <Link className="text-action" href={agentLinks.settings(id, 'spending')}>
          Spending limits
        </Link>
      </div>
      <dl className="overview-facts">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function AgentOverview({
  id,
  name,
  setup,
  lifecycle,
  globalPaused,
  version,
  runningVersion,
  worked,
  recentFailures,
  pendingApprovals,
  usage,
  budgets,
  keySource,
  xAccount,
  routines,
  board,
  failedKnowledge,
}: {
  id: string;
  name: string;
  /** The remaining setup steps, while there are any. */
  setup?: ReactNode;
  lifecycle: LifecycleState;
  globalPaused: boolean;
  version: number;
  runningVersion?: number;
  /** It did something before it had one ongoing session. */
  worked: boolean;
  /** Failed runs in the last day, counted past the History preview's limit. */
  recentFailures: number;
  pendingApprovals: number;
  usage: BudgetUsageView;
  budgets: AgentBudgets;
  keySource: OpenRouterKeySource;
  xAccount: XAccount;
  routines: AgentRoutine[];
  board: RoutineBoard;
  failedKnowledge: number;
}) {
  const items = attentionItems({
    id,
    pendingApprovals,
    keySource,
    xAccount,
    problem: board.mission?.lastError ?? null,
    recentFailures,
    failedKnowledge,
    settingUp: Boolean(setup),
    routines,
  });
  // A new agent has nothing to report, so its setup steps are the whole page.
  if (setup && !worked && !board.mission)
    return (
      <div className="agent-overview agent-overview-new">
        {setup}
        {items.length > 0 && <AttentionPanel items={items} />}
      </div>
    );
  return (
    <div className="agent-overview">
      <StatusPanel name={name} lifecycle={lifecycle} globalPaused={globalPaused} />
      {setup}
      <div className="agent-overview-grid">
        <div className="agent-overview-column">
          <AttentionPanel items={items} />
          <AgentPlan id={id} name={name} mission={board.mission} lifecycle={lifecycle} />
          <UpNextPanel items={upNext(id, board)} working={canAcceptBackgroundWork(lifecycle)} />
        </div>
        <div className="agent-overview-column">
          <RoutinesPanel
            id={id}
            version={version}
            runningVersion={runningVersion}
            routines={routines}
          />
          <UsagePanel id={id} usage={usage} budgets={budgets} />
        </div>
      </div>
    </div>
  );
}
