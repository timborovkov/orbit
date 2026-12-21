import Link from 'next/link';

import {
  Activity,
  ArrowRight,
  CircleAlert,
  CircleCheck,
  Gauge,
  Power,
  Radio,
  ScrollText,
} from 'lucide-react';

import { setAgentLifecycle } from '@/actions/lifecycle';
import type { BudgetUsageView } from '@/app/budget-settings';
import { routineState } from '@/app/routine-summary';
import { WorkspaceForm } from '@/app/workspace-form';
import { formatCapDollars, formatSpendDollars } from '@/lib/budget-money';
import type { AgentBudgets } from '@/lib/budgets';
import { formatAge, formatUtcTimestamp } from '@/lib/format';
import { lifecycleLabels, type LifecycleState } from '@/lib/lifecycle';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import type { StoredAgentConfig } from '@/lib/runtime/config';
import { sortHistoryRunsNewestFirst } from '@/lib/runtime/history-filters';
import type { OpenRouterKeySource } from '@/lib/runtime/openrouter-key';
import type { getAgentWorkspace } from '@/lib/server/workspace-queries';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';
import { plainTextSnippet } from '@/lib/text/plain-snippet';

type Workspace = NonNullable<Awaited<ReturnType<typeof getAgentWorkspace>>>;

const lifecycleSummary: Record<LifecycleState, string> = {
  shadow: 'Working in rehearsal. Drafts and decisions are recorded, nothing is sent.',
  live: 'Working and sending through the channels its permissions and approval rules allow.',
  paused: 'Not taking new work. Runs already in progress finish or expire.',
  stopped: 'Stopped. Pending work was cancelled and nothing is sent.',
};

const lifecycleMoves: Record<LifecycleState, { to: LifecycleState; label: string }[]> = {
  shadow: [
    { to: 'live', label: 'Go live' },
    { to: 'paused', label: 'Pause' },
  ],
  live: [
    { to: 'paused', label: 'Pause' },
    { to: 'shadow', label: 'Return to Shadow' },
  ],
  paused: [
    { to: 'shadow', label: 'Resume in Shadow' },
    { to: 'live', label: 'Resume Live' },
  ],
  stopped: [{ to: 'shadow', label: 'Restart in Shadow' }],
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
}: {
  base: string;
  pendingApprovals: number;
  keySource: OpenRouterKeySource;
  xAccount: XAccount;
  recentFailures: number;
  failedKnowledge: number;
}) {
  const items: (AttentionItem | false)[] = [
    pendingApprovals > 0 && {
      id: 'approvals',
      text: `${plural(pendingApprovals, 'proposal is', 'proposals are')} waiting for your decision`,
      action: 'Review',
      href: `${base}?tab=approvals`,
    },
    keySource === 'none' && {
      id: 'model',
      text: 'No model key is connected, so this agent cannot run',
      action: 'Connect OpenRouter',
      href: `${base}?tab=access&access=openrouter`,
    },
    xAccount.connectionHealth === 'Reconnect required' && {
      id: 'x',
      text: `The X account @${xAccount.connection?.username} needs to be reconnected`,
      action: 'Open X account',
      href: `${base}?tab=access&access=approvals`,
    },
    recentFailures > 0 && {
      id: 'failures',
      text: `${plural(recentFailures, 'run', 'runs')} failed or stopped early in the last 24 hours`,
      action: 'Open History',
      href: `${base}?tab=history`,
    },
    failedKnowledge > 0 && {
      id: 'knowledge',
      text: `${plural(failedKnowledge, 'knowledge document', 'knowledge documents')} could not be processed`,
      action: 'Open Knowledge',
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
}: {
  id: string;
  name: string;
  lifecycle: LifecycleState;
  globalPaused: boolean;
}) {
  return (
    <section className="agent-status surface" aria-labelledby="agent-status-heading">
      <div className="agent-status-copy">
        <h2 id="agent-status-heading">
          <Power aria-hidden="true" />
          {name} is {lifecycle === 'shadow' ? 'in Shadow' : lifecycleLabels[lifecycle]}
        </h2>
        <p className="muted">{lifecycleSummary[lifecycle]}</p>
        {globalPaused && (
          <p className="agent-status-note" role="status">
            The workspace outbound pause is on, so nothing is sent for any agent.{' '}
            <Link href="/">Open workspace controls</Link>
          </p>
        )}
      </div>
      <div className="agent-status-actions" role="group" aria-label="Change lifecycle">
        {lifecycleMoves[lifecycle].map((move) => (
          <WorkspaceForm
            key={move.to}
            action={setAgentLifecycle}
            label={move.label}
            variant="outline"
          >
            <input type="hidden" name="agentId" value={id} />
            <input type="hidden" name="lifecycle" value={move.to} />
          </WorkspaceForm>
        ))}
        <Link className="text-action" href={`/agents/${id}?tab=access&access=lifecycle`}>
          All modes
        </Link>
      </div>
    </section>
  );
}

function AttentionPanel({ items }: { items: AttentionItem[] }) {
  return (
    <section className="surface" aria-labelledby="agent-attention-heading">
      <div className="panel-heading">
        <h2 id="agent-attention-heading">
          <CircleAlert aria-hidden="true" />
          Needs you
        </h2>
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
        <h2 id="agent-recent-heading">
          <Activity aria-hidden="true" />
          Recent runs
        </h2>
        {runs.length > 0 && (
          <Link className="text-action" href={`${base}?tab=history`}>
            All runs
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
                  {plainTextSnippet(run.sourceTitle, 100) || 'Untitled run'}
                </span>
                <span className="overview-run-state" data-state={run.displayStatus}>
                  {run.displayStatus === 'awaiting_approval'
                    ? 'Awaiting approval'
                    : run.displayStatus}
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
          Nothing has run yet. <Link href={`${base}?tab=playground`}>Try a first run</Link> in
          Playground.
        </p>
      )}
    </section>
  );
}

function ChannelsPanel({
  base,
  config,
  version,
  runningVersion,
  xAccount,
  mailbox,
  approvalTools,
}: {
  base: string;
  config: StoredAgentConfig;
  version: number;
  runningVersion?: number;
  xAccount: XAccount;
  mailbox: Mailbox;
  approvalTools: string[];
}) {
  const approvals = new Set(approvalTools);
  const routines = channelRoutines().map((routine) => ({
    id: routine.id,
    label: routine.label,
    ...routineState(routine, config, xAccount.connection, Boolean(mailbox?.enabled), approvals),
  }));
  return (
    <section className="surface" aria-labelledby="agent-channels-heading">
      <div className="panel-heading">
        <h2 id="agent-channels-heading">
          <Radio aria-hidden="true" />
          Channels and routines
        </h2>
        <Link className="text-action" href={`${base}?tab=routines`}>
          Manage
        </Link>
      </div>
      <dl className="overview-facts">
        <div>
          <dt>Email</dt>
          <dd>
            {mailbox?.enabled ? (
              mailbox.address
            ) : (
              <Link href={`${base}?tab=email`}>
                {mailbox ? `${mailbox.address} · disabled` : 'Set up email'}
              </Link>
            )}
          </dd>
        </div>
        <div>
          <dt>X</dt>
          <dd>
            {xAccount.connection ? (
              `@${xAccount.connection.username}`
            ) : (
              <Link href={`${base}?tab=access&access=approvals`}>Not connected</Link>
            )}
          </dd>
        </div>
      </dl>
      {runningVersion && runningVersion !== version && (
        // Routine states come from the saved settings, which the agent picks up on activation.
        <p className="muted">
          Routines as saved in version {version}. The agent runs version {runningVersion}.
        </p>
      )}
      <ul className="overview-routines" role="list">
        {routines.map((routine) => (
          <li key={routine.id} data-enabled={routine.enabled}>
            <span>{routine.label}</span>
            <span className="overview-routine-state">{routine.summary}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function spendLine(micros: bigint, capCents: number | null) {
  const spent = formatSpendDollars(micros);
  return capCents === null ? `${spent} · no cap` : `${spent} of ${formatCapDollars(capCents)}`;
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
    ['Spend today', spendLine(usage.day.spendMicros, budgets.dailySpendCents)],
    ['Spend this month', spendLine(usage.month.spendMicros, budgets.monthlySpendCents)],
    ['Model calls today', `${usage.day.requests} of ${budgets.dailyRequests}`],
    ['Sent today', `${usage.day.outboundActions} of ${budgets.dailyOutboundActions}`],
    [
      'In progress',
      plural(usage.activeRuns, 'run', 'runs') +
        (scheduledFollowUps > 0
          ? ` · ${plural(scheduledFollowUps, 'follow-up', 'follow-ups')} scheduled`
          : ''),
    ],
  ];
  return (
    <section className="surface" aria-labelledby="agent-usage-heading">
      <div className="panel-heading">
        <h2 id="agent-usage-heading">
          <Gauge aria-hidden="true" />
          Usage
        </h2>
        <Link className="text-action" href={`${base}?tab=access&access=budgets`}>
          Budgets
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

function BriefPanel({
  base,
  mission,
  version,
  runningVersion,
}: {
  base: string;
  mission: string;
  version: number;
  runningVersion?: number;
}) {
  return (
    <section className="surface" aria-labelledby="agent-brief-heading">
      <div className="panel-heading">
        <h2 id="agent-brief-heading">
          <ScrollText aria-hidden="true" />
          Brief
        </h2>
        <Link className="text-action" href={`${base}?tab=configure`}>
          Edit
        </Link>
      </div>
      <div className="panel-body">
        <p className="overview-mission">{plainTextSnippet(mission, 320) || 'No mission yet.'}</p>
        <p className="muted">
          {runningVersion && runningVersion !== version
            ? `Running version ${runningVersion} · editing version ${version}`
            : `Configuration version ${version}`}
        </p>
      </div>
    </section>
  );
}

export function AgentOverview({
  id,
  name,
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
  return (
    <div className="agent-overview">
      <StatusPanel id={id} name={name} lifecycle={lifecycle} globalPaused={globalPaused} />
      <div className="agent-overview-grid">
        <div className="agent-overview-column">
          <AttentionPanel
            items={attentionItems({
              base,
              pendingApprovals,
              keySource,
              xAccount,
              recentFailures,
              failedKnowledge,
            })}
          />
          <RecentRunsPanel base={base} runs={runs} now={now} />
        </div>
        <div className="agent-overview-column">
          <ChannelsPanel
            base={base}
            config={config}
            version={version}
            runningVersion={runningVersion}
            xAccount={xAccount}
            mailbox={mailbox}
            approvalTools={approvalTools}
          />
          <UsagePanel
            base={base}
            usage={usage}
            budgets={budgets}
            scheduledFollowUps={scheduledFollowUps}
          />
          <BriefPanel
            base={base}
            mission={config.mission}
            version={version}
            runningVersion={runningVersion}
          />
        </div>
      </div>
    </div>
  );
}
