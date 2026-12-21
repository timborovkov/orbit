import { Suspense } from 'react';

import Link from 'next/link';

import {
  Activity,
  ArrowRight,
  Bot,
  CheckCheck,
  CirclePause,
  Inbox,
  Play,
  ShieldCheck,
} from 'lucide-react';

import { setGlobalPause } from '@/actions/controls';
import { AgentRoster } from '@/app/agent-roster';
import { CreateAgent } from '@/app/create-agent';
import { OverviewMetrics, OverviewSkeleton } from '@/app/overview-sections';
import { SubmitButton } from '@/components/ui/submit-button';
import { formatRelativeTime, formatUtcTimestamp } from '@/lib/format';
import { getOverview } from '@/lib/server/workspace-queries';

export default async function Home() {
  const overview = await getOverview();
  return (
    <main id="main" tabIndex={-1} className="workspace-main">
      <Suspense
        fallback={
          <>
            <div className="page-heading">
              <h1>Overview</h1>
            </div>
            <OverviewSkeleton />
          </>
        }
      >
        <OverviewContent {...overview} />
      </Suspense>
    </main>
  );
}

async function OverviewContent({
  data,
  pendingApprovalCount,
}: Awaited<ReturnType<typeof getOverview>>) {
  const [{ team, events, state, presets }, pending] = await Promise.all([
    data,
    pendingApprovalCount,
  ]);
  const paused = state.at(0)?.paused ?? true;
  return (
    <>
      <div className="page-heading">
        <h1>Overview</h1>
        <CreateAgent templates={presets} />
      </div>
      <OverviewMetrics
        counts={[
          team.length,
          team.filter((a) => a.lifecycle === 'shadow').length,
          team.filter((a) => a.lifecycle === 'live').length,
        ]}
      />
      <div className="overview-layout">
        <div className="overview-column">
          <section className="surface" id="agents" aria-labelledby="agents-title">
            <div className="panel-heading">
              <h2 id="agents-title">
                <Bot />
                Agents
              </h2>
              <Link href="/agents" className="text-action">
                View all <ArrowRight size={14} />
              </Link>
            </div>
            <AgentRoster
              agents={team.slice(0, 5).map(({ lastRunAt, ...agent }) => ({
                ...agent,
                lastRun: lastRunAt && formatRelativeTime(lastRunAt),
              }))}
            />
          </section>
          <section className="surface" id="activity" aria-labelledby="activity-title">
            <div className="panel-heading">
              <h2 id="activity-title">
                <Activity />
                Recent activity
              </h2>
            </div>
            {events.length ? (
              <ol className="audit-feed">
                {events.map((event) => (
                  <li key={event.id}>
                    <i aria-hidden="true" />
                    <div>
                      <p>{event.action}</p>
                      <span>{event.actor}</span>
                    </div>
                    <time
                      title={formatUtcTimestamp(event.createdAt)}
                      dateTime={event.createdAt.toISOString()}
                    >
                      {formatRelativeTime(event.createdAt)}
                    </time>
                  </li>
                ))}
              </ol>
            ) : (
              <div className="panel-body">
                <p className="muted">Agent changes and reviews will appear here.</p>
              </div>
            )}
          </section>
        </div>
        <div className="overview-column">
          <section className="surface" aria-labelledby="review-title">
            <div className="panel-heading">
              <h2 id="review-title">
                <Inbox />
                Approval queue
              </h2>
            </div>
            <div className="panel-body">
              <p className="review-count">{pending}</p>
              <p className="muted">
                {pending === 1 ? 'proposal waiting for review' : 'proposals waiting for review'}
              </p>
              <Link className="panel-action" href="/approvals">
                <CheckCheck size={16} />
                Open approvals
                <ArrowRight size={14} />
              </Link>
            </div>
          </section>
          <section id="controls" className="surface" aria-labelledby="controls-title">
            <div className="panel-heading">
              <h2 id="controls-title">
                <ShieldCheck />
                Outbound controls
              </h2>
            </div>
            <div className="panel-body">
              <div className="pause-heading">
                <h3>Global pause</h3>
                <span className="lifecycle-pill" data-state={paused ? 'paused' : 'live'}>
                  <i />
                  {paused ? 'Paused' : 'Released'}
                </span>
              </div>
              <p className="muted">
                {paused
                  ? 'Outbound actions are paused for every agent.'
                  : 'Live agents can send actions under their configured approval rules.'}
              </p>
              <form action={setGlobalPause}>
                <input type="hidden" name="paused" value={paused ? 'false' : 'true'} />
                <SubmitButton variant="outline" className="panel-action" pendingLabel="Saving…">
                  {paused ? <Play size={14} /> : <CirclePause size={14} />}
                  {paused ? 'Release global pause' : 'Pause all outbound actions'}
                </SubmitButton>
              </form>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
