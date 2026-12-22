import type { ReactNode } from 'react';

import Link from 'next/link';

import { ArrowRight, CircleCheck } from 'lucide-react';

import { setAgentLifecycle } from '@/actions/lifecycle';
import { type AgentRoutine, problemHref, routineHref } from '@/app/agent-routines';
import type { BudgetUsageView } from '@/app/budget-settings';
import { Moment } from '@/app/moment';
import { RoutineLinks } from '@/app/routine-links';
import { WorkspaceForm } from '@/app/workspace-form';
import { formatCapDollars, formatSpendDollars } from '@/lib/budget-money';
import type { AgentBudgets } from '@/lib/budgets';
import { formatAge, formatUtcTimestamp } from '@/lib/format';
import { canAcceptBackgroundWork, type LifecycleState } from '@/lib/lifecycle';
import { runStatusLabel } from '@/lib/run-status';
import { sortHistoryRunsNewestFirst } from '@/lib/runtime/history-filters';
import type { OpenRouterKeySource } from '@/lib/runtime/openrouter-key';
import { X_PUBLISH_ROUTINE } from '@/lib/runtime/routines/settings';
import type { RoutineBoard } from '@/lib/server/routine-board';
import type { getAgentWorkspace } from '@/lib/server/workspace-queries';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';
import { plainTextSnippet } from '@/lib/text/plain-snippet';

type Workspace = NonNullable<Awaited<ReturnType<typeof getAgentWorkspace>>>;

const lifecycleSummary: Record<LifecycleState, string> = {
  shadow: 'It reads, decides and drafts as it would for real. Nothing is sent.',
  live: 'It is working and can send wherever you allowed it to.',
  paused: 'It takes no new work. Anything already in progress finishes.',
  stopped: 'Waiting work was cancelled and nothing is sent.',
};

const lifecycleTitle: Record<LifecycleState, string> = {
  shadow: 'is practising',
  live: 'is live',
  paused: 'is paused',
  stopped: 'is stopped',
};

const lifecycleMoves: Record<
  LifecycleState,
  { to: LifecycleState; label: string; primary?: boolean }[]
> = {
  shadow: [
    { to: 'live', label: 'Go live', primary: true },
    { to: 'paused', label: 'Pause' },
  ],
  live: [
    { to: 'paused', label: 'Pause' },
    { to: 'shadow', label: 'Back to practice' },
  ],
  paused: [
    { to: 'live', label: 'Resume live' },
    { to: 'shadow', label: 'Resume in practice' },
  ],
  stopped: [{ to: 'shadow', label: 'Restart in practice' }],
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
  base,
  pendingApprovals,
  keySource,
  xAccount,
  recentFailures,
  failedKnowledge,
  settingUp,
  routines,
}: {
  id: string;
  base: string;
  pendingApprovals: number;
  keySource: OpenRouterKeySource;
  xAccount: XAccount;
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
      href: `${base}?tab=approvals`,
    },
    keySource === 'none' &&
      !settingUp && {
        id: 'model',
        text: 'No AI model is connected, so nothing can run',
        action: 'Connect a model',
        href: `${base}?tab=access&access=models`,
      },
    xAccount.connectionHealth === 'Reconnect required' && {
      id: 'x',
      text: `The X account @${xAccount.connection?.username} needs to be reconnected`,
      action: 'Reconnect',
      href: `${base}?tab=x-channel`,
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
          text: `${blocked.map(({ state }) => `“${state.title}”`).join(' and ')} cannot run fully. ${blocked[0].state.problem}`,
          action: 'Fix',
          href: problemHref(agentId, blocked[0]),
        }))),
    recentFailures > 0 && {
      id: 'failures',
      text: `${plural(recentFailures, 'piece of work', 'pieces of work')} failed in the last 24 hours`,
      action: 'See what happened',
      href: `${base}?tab=history`,
    },
    failedKnowledge > 0 && {
      id: 'knowledge',
      text: `${plural(failedKnowledge, 'knowledge document', 'knowledge documents')} could not be processed`,
      action: 'Open knowledge',
      href: `${base}?tab=knowledge`,
    },
  ];
  return items.filter((item): item is AttentionItem => item !== false);
}

function StatusPanel({
  id,
  name,
  lifecycle,
  globalPaused,
  ready,
}: {
  id: string;
  name: string;
  lifecycle: LifecycleState;
  globalPaused: boolean;
  /** Setup is complete, so going live is on offer. */
  ready: boolean;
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
      <div className="agent-status-actions" role="group" aria-label="Change mode">
        {lifecycleMoves[lifecycle]
          .filter((move) => ready || move.to !== 'live')
          .map((move) => (
            <WorkspaceForm
              key={move.to}
              action={setAgentLifecycle}
              label={move.label}
              variant={move.primary ? 'default' : 'outline'}
            >
              <input type="hidden" name="agentId" value={id} />
              <input type="hidden" name="lifecycle" value={move.to} />
            </WorkspaceForm>
          ))}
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

function RecentRunsPanel({
  base,
  runs,
  now,
}: {
  base: string;
  runs: Workspace['history'];
  now: Date;
}) {
  return (
    <section className="surface" aria-labelledby="agent-recent-heading">
      <div className="panel-heading">
        <h2 id="agent-recent-heading">Recent work</h2>
        {runs.length > 0 && (
          <Link className="text-action" href={`${base}?tab=history`}>
            See all
            <ArrowRight aria-hidden="true" size={14} />
          </Link>
        )}
      </div>
      {runs.length ? (
        <ul className="overview-runs" role="list">
          {runs.slice(0, 6).map((run) => (
            <li key={run.id}>
              <Link href={`${base}?run=${run.id}`}>
                <span className="overview-run-source">{run.channelName}</span>
                <span className="overview-run-title">
                  {plainTextSnippet(run.sourceTitle, 100) || 'Untitled'}
                </span>
                <span className="overview-run-state" data-state={run.displayStatus}>
                  {runStatusLabel(run.displayStatus)}
                </span>
                <time
                  dateTime={run.createdAt.toISOString()}
                  title={formatUtcTimestamp(run.createdAt)}
                >
                  {formatAge(run.createdAt, now)} ago
                </time>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="panel-body muted">
          No work yet. <Link href={`${base}?tab=playground`}>Give it something to try</Link>.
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

/** What it will do at a known time. Checks happen all day, so the routines list shows those. */
function upNext(
  id: string,
  base: string,
  routines: AgentRoutine[],
  board: RoutineBoard,
  followUps: { id: string; subject: string; dueAt: Date }[],
): UpNextItem[] {
  const publishing = routines.find(({ routine }) => routine.id === X_PUBLISH_ROUTINE);
  const posts = publishing?.tone === 'on' ? publishing.planned : [];
  return [
    ...posts
      .filter((run) => !run.running)
      .map((run) => ({
        id: run.jobId,
        at: run.at,
        text: 'Writes a post',
        detail: publishing?.state.summary ?? '',
        href: routineHref(id, X_PUBLISH_ROUTINE),
      })),
    ...board.delayed.map((reply) => ({
      id: reply.id,
      at: reply.at,
      text: `Answers ${reply.author ?? 'a message'}`,
      detail: 'Waits in case they write more',
      href: routineHref(id, reply.routine),
    })),
    ...followUps.map((item) => ({
      id: item.id,
      at: item.dueAt,
      text: item.subject,
      detail: 'Follow-up',
      href: `${base}?tab=follow-ups`,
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
            ? 'No posts or follow-ups are planned. It still answers what comes in.'
            : 'Nothing happens until you resume it.'}
        </p>
      )}
    </section>
  );
}

function RoutinesPanel({
  id,
  base,
  version,
  runningVersion,
  routines,
}: {
  id: string;
  base: string;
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
        <Link className="text-action" href={`${base}?tab=routines`}>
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
  base,
  usage,
  budgets,
  scheduledFollowUps,
}: {
  base: string;
  usage: BudgetUsageView;
  budgets: AgentBudgets;
  scheduledFollowUps: number;
}) {
  const facts = [
    ['Spent today', spendLine(usage.day.spendMicros, budgets.dailySpendCents)],
    ['Spent this month', spendLine(usage.month.spendMicros, budgets.monthlySpendCents)],
    ['Messages and posts sent today', String(usage.day.outboundActions)],
    ['Working on now', String(usage.activeRuns)],
    ['Follow-ups planned', String(scheduledFollowUps)],
  ];
  return (
    <section className="surface" aria-labelledby="agent-usage-heading">
      <div className="panel-heading">
        <h2 id="agent-usage-heading">Today</h2>
        <Link className="text-action" href={`${base}?tab=access&access=budgets`}>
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
  history,
  recentFailures,
  pendingApprovals,
  usage,
  budgets,
  keySource,
  xAccount,
  routines,
  board,
  failedKnowledge,
  followUps,
  renderedAt,
}: {
  id: string;
  name: string;
  /** The remaining setup steps, while there are any. */
  setup?: ReactNode;
  lifecycle: LifecycleState;
  globalPaused: boolean;
  version: number;
  runningVersion?: number;
  history: Workspace['history'];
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
  /** Those still to come. */
  followUps: { id: string; subject: string; dueAt: Date }[];
  renderedAt: string;
}) {
  const base = `/agents/${id}`;
  const now = new Date(renderedAt);
  const runs = sortHistoryRunsNewestFirst(history);
  const items = attentionItems({
    id,
    base,
    pendingApprovals,
    keySource,
    xAccount,
    recentFailures,
    failedKnowledge,
    settingUp: Boolean(setup),
    routines,
  });
  // A new agent has nothing to report, so its setup steps are the whole page.
  if (setup && !runs.length)
    return (
      <div className="agent-overview agent-overview-new">
        {setup}
        {items.length > 0 && <AttentionPanel items={items} />}
      </div>
    );
  return (
    <div className="agent-overview">
      <StatusPanel
        id={id}
        name={name}
        lifecycle={lifecycle}
        globalPaused={globalPaused}
        ready={!setup}
      />
      {setup}
      <div className="agent-overview-grid">
        <div className="agent-overview-column">
          <AttentionPanel items={items} />
          <UpNextPanel
            items={upNext(id, base, routines, board, followUps)}
            working={canAcceptBackgroundWork(lifecycle)}
          />
          <RecentRunsPanel base={base} runs={runs} now={now} />
        </div>
        <div className="agent-overview-column">
          <RoutinesPanel
            id={id}
            base={base}
            version={version}
            runningVersion={runningVersion}
            routines={routines}
          />
          <UsagePanel
            base={base}
            usage={usage}
            budgets={budgets}
            scheduledFollowUps={followUps.length}
          />
        </div>
      </div>
    </div>
  );
}
