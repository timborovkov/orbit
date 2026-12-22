import type { ReactNode } from 'react';

import Link from 'next/link';

import { ArrowRight, CircleCheck } from 'lucide-react';

import { setAgentLifecycle } from '@/actions/lifecycle';
import type { BudgetUsageView } from '@/app/budget-settings';
import { routineState } from '@/app/routine-summary';
import { WorkspaceForm } from '@/app/workspace-form';
import { formatCapDollars, formatSpendDollars } from '@/lib/budget-money';
import type { AgentBudgets } from '@/lib/budgets';
import { formatAge, formatUtcTimestamp } from '@/lib/format';
import type { LifecycleState } from '@/lib/lifecycle';
import { runStatusLabel } from '@/lib/run-status';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import type { StoredAgentConfig } from '@/lib/runtime/config';
import { sortHistoryRunsNewestFirst } from '@/lib/runtime/history-filters';
import type { OpenRouterKeySource } from '@/lib/runtime/openrouter-key';
import { EMAIL_REPLY_ROUTINE } from '@/lib/runtime/routines/settings';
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
type Mailbox = { enabled: boolean; address: string } | null | undefined;
interface AttentionItem {
  id: string;
  text: string;
  action: string;
  href: string;
}

function attentionItems({
  base,
  pendingApprovals,
  keySource,
  xAccount,
  recentFailures,
  failedKnowledge,
  settingUp,
  routines,
}: {
  base: string;
  pendingApprovals: number;
  keySource: OpenRouterKeySource;
  xAccount: XAccount;
  recentFailures: number;
  failedKnowledge: number;
  /** The setup steps already ask for what is missing. */
  settingUp: boolean;
  routines: OverviewRoutine[];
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
            routines.filter((routine) => routine.problem),
            (routine) => `${routine.tab}:${routine.problem}`,
          ).values(),
        ].map((blocked) => ({
          id: `routine-${blocked[0].id}`,
          text: `${blocked.map(({ title }) => `“${title}”`).join(' and ')} cannot run fully. ${blocked[0].problem}`,
          action: 'Fix',
          href: `${base}?tab=${blocked[0].tab}#routine-${blocked[0].id}-heading`,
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

function overviewRoutines({
  config,
  xAccount,
  mailbox,
  approvalTools,
  enabledTools,
}: {
  config: StoredAgentConfig;
  xAccount: XAccount;
  mailbox: Mailbox;
  approvalTools: string[];
  enabledTools: string[];
}) {
  const approvals = new Set(approvalTools);
  const tools = new Set(enabledTools);
  return channelRoutines().map((routine) => ({
    id: routine.id,
    tab: routine.id === EMAIL_REPLY_ROUTINE ? 'email-channel' : 'x-channel',
    ...routineState(routine, config, xAccount, Boolean(mailbox?.enabled), approvals, tools),
  }));
}
type OverviewRoutine = ReturnType<typeof overviewRoutines>[number];

function ChannelsPanel({
  base,
  version,
  runningVersion,
  xAccount,
  mailbox,
  browsing,
  routines,
}: {
  base: string;
  version: number;
  runningVersion?: number;
  xAccount: XAccount;
  mailbox: Mailbox;
  browsing: boolean;
  routines: OverviewRoutine[];
}) {
  const channels = [
    { tab: 'email-channel', label: 'Email', value: mailbox?.enabled ? mailbox.address : undefined },
    {
      tab: 'x-channel',
      label: 'X',
      value: xAccount.connection ? `@${xAccount.connection.username}` : undefined,
    },
    { tab: 'browser-settings', label: 'Browser', value: browsing ? 'On' : undefined },
  ];
  return (
    <section className="surface" aria-labelledby="agent-channels-heading">
      <div className="panel-heading">
        <h2 id="agent-channels-heading">Where it works</h2>
      </div>
      {runningVersion && runningVersion !== version && (
        // Routine states come from the saved settings, which the agent picks up on activation.
        <p className="panel-body muted">
          As saved in version {version}. The agent still runs version {runningVersion}.
        </p>
      )}
      <ul className="overview-channels" role="list">
        {channels.map(({ tab, label, value }) => {
          const active = routines.filter(
            (routine) => routine.tab === tab && routine.choice !== 'off',
          );
          return (
            <li key={tab}>
              <p>
                <strong>{label}</strong>
                <span className="muted">{value ?? 'Not set up'}</span>
                <Link className="text-action" href={`${base}?tab=${tab}`}>
                  {value ? 'Change' : 'Set up'}
                  <span className="sr-only"> {label}</span>
                </Link>
              </p>
              {active.length > 0 && (
                <ul role="list">
                  {active.map((routine) => (
                    <li key={routine.id} data-problem={Boolean(routine.problem)}>
                      <span>{routine.title}</span>
                      <span className="muted">{routine.problem ?? routine.summary}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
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
  enabledTools,
  lifecycle,
  globalPaused,
  config,
  version,
  runningVersion,
  history,
  recentFailures,
  pendingApprovals,
  usage,
  budgets,
  keySource,
  xAccount,
  mailbox,
  approvalTools,
  failedKnowledge,
  scheduledFollowUps,
  renderedAt,
}: {
  id: string;
  name: string;
  /** The remaining setup steps, while there are any. */
  setup?: ReactNode;
  enabledTools: string[];
  lifecycle: LifecycleState;
  globalPaused: boolean;
  config: StoredAgentConfig;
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
  mailbox: Mailbox;
  approvalTools: string[];
  failedKnowledge: number;
  scheduledFollowUps: number;
  renderedAt: string;
}) {
  const base = `/agents/${id}`;
  const now = new Date(renderedAt);
  const runs = sortHistoryRunsNewestFirst(history);
  const routines = overviewRoutines({ config, xAccount, mailbox, approvalTools, enabledTools });
  const items = attentionItems({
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
          <RecentRunsPanel base={base} runs={runs} now={now} />
        </div>
        <div className="agent-overview-column">
          <ChannelsPanel
            base={base}
            version={version}
            runningVersion={runningVersion}
            xAccount={xAccount}
            mailbox={mailbox}
            browsing={enabledTools.includes('browser.task')}
            routines={routines}
          />
          <UsagePanel
            base={base}
            usage={usage}
            budgets={budgets}
            scheduledFollowUps={scheduledFollowUps}
          />
        </div>
      </div>
    </div>
  );
}
