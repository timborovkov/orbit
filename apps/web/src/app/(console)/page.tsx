import { Suspense } from 'react';

import Link from 'next/link';

import { ArrowRight, ChevronDown, CircleCheck, CirclePause, Play } from 'lucide-react';

import { setGlobalPause } from '@/actions/controls';
import { AgentRoster } from '@/app/agent-roster';
import { CreateAgent } from '@/app/create-agent';
import { Clock, Moment } from '@/app/moment';
import { OverviewSkeleton } from '@/app/overview-sections';
import { SubmitButton } from '@/components/ui/submit-button';
import { formatRelativeTime, formatUtcTimestamp } from '@/lib/format';
import { getComingUp } from '@/lib/server/routine-board';
import { getOverview } from '@/lib/server/workspace-queries';

export default async function Home() {
  const overview = await getOverview();
  return (
    <main id="main" tabIndex={-1} className="workspace-main">
      <Suspense
        fallback={
          <>
            <div className="page-heading">
              <h1>Home</h1>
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

type Overview = Awaited<Awaited<ReturnType<typeof getOverview>>['data']>;

/** What the administrator has to decide or look into, one line for each agent and reason. */
function waitingItems(team: Overview['team']) {
  return team.flatMap(({ id, name, pendingApprovals, recentFailures, problem }) => [
    ...(pendingApprovals > 0
      ? [
          {
            key: `${id}-approvals`,
            text: `${name} has ${pendingApprovals} ${pendingApprovals === 1 ? 'request' : 'requests'} waiting for your approval`,
            action: 'Review',
            href: `/approvals?agent=${id}`,
          },
        ]
      : []),
    ...(problem
      ? [
          {
            key: `${id}-problem`,
            text: `${name} ran into a problem and will try again. ${problem}`,
            action: 'See what it did',
            href: `/agents/${id}?tab=log`,
          },
        ]
      : []),
    ...(recentFailures > 0
      ? [
          {
            key: `${id}-failures`,
            text: `${recentFailures} ${recentFailures === 1 ? 'piece' : 'pieces'} of ${name}’s work failed in the last 24 hours`,
            action: 'See what happened',
            href: `/agents/${id}?tab=history`,
          },
        ]
      : []),
  ]);
}

function SendingControl({ paused }: { paused: boolean }) {
  return (
    <section
      id="sending"
      className="surface sending-control"
      data-paused={paused}
      aria-labelledby="sending-title"
    >
      <div>
        <h2 id="sending-title">{paused ? 'Sending is off' : 'Sending is on'}</h2>
        <p className="muted">
          {paused
            ? 'Agents keep working, but nothing they write leaves Orbit.'
            : 'Live agents send where you allowed it. Switch it off to hold everything at once.'}
        </p>
      </div>
      <form action={setGlobalPause}>
        <input type="hidden" name="paused" value={paused ? 'false' : 'true'} />
        <SubmitButton variant={paused ? 'default' : 'outline'} pendingLabel="Saving…">
          {paused ? <Play size={14} /> : <CirclePause size={14} />}
          {paused ? 'Resume sending' : 'Pause all sending'}
        </SubmitButton>
      </form>
    </section>
  );
}

async function OverviewContent({ data }: Awaited<ReturnType<typeof getOverview>>) {
  const [{ team, events, state, presets }, comingUp] = await Promise.all([data, getComingUp()]);
  const now = new Date().toISOString();
  const paused = state.at(0)?.paused ?? true;
  const waiting = waitingItems(team);
  // While it is off it explains why nothing goes out, so it moves to the top.
  const sending = <SendingControl paused={paused} />;
  return (
    <>
      <div className="page-heading">
        <h1>Home</h1>
        <CreateAgent templates={presets} />
      </div>
      <div className="home-layout">
        {paused && team.length > 0 && sending}
        {team.length > 0 && (
          <section className="surface" aria-labelledby="review-title">
            <div className="panel-heading">
              <h2 id="review-title">Needs you</h2>
            </div>
            {waiting.length ? (
              <ul className="attention-list" role="list">
                {waiting.map(({ key, text, action, href }) => (
                  <li key={key}>
                    <span>{text}</span>
                    <Link className="text-action" href={href}>
                      {action}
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
        )}
        {comingUp.length > 0 && <ComingUp items={comingUp} now={now} />}
        <section className="surface" id="agents" aria-labelledby="agents-title">
          <div className="panel-heading">
            <h2 id="agents-title">Agents</h2>
            {team.length > 5 && (
              <Link href="/agents" className="text-action">
                View all {team.length} <ArrowRight size={14} />
              </Link>
            )}
          </div>
          <AgentRoster
            signals={false}
            agents={team.slice(0, 5).map(({ lastWorkedAt, ...agent }) => ({
              ...agent,
              lastWorked: lastWorkedAt && formatRelativeTime(lastWorkedAt),
            }))}
          />
        </section>
        {!paused && team.length > 0 && sending}
        {events.length > 0 && (
          <details className="surface home-changes" id="activity">
            <summary>
              <h2>Recent changes to the workspace</h2>
              <ChevronDown size={16} className="disclosure-chevron" aria-hidden="true" />
            </summary>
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
          </details>
        )}
      </div>
    </>
  );
}

function ComingUp({ items, now }: { items: Awaited<ReturnType<typeof getComingUp>>; now: string }) {
  return (
    <section className="surface" aria-labelledby="coming-title">
      <div className="panel-heading">
        <h2 id="coming-title">Coming up</h2>
      </div>
      <Clock now={now}>
        <ol className="up-next">
          {items.map((item) => (
            <li key={item.id}>
              <Link href={item.href}>
                <Moment at={item.at.toISOString()} />
                <span>
                  <strong>{item.text}</strong>
                  <small>
                    {item.agent}
                    {item.practising ? ', practising' : ''}
                  </small>
                </span>
              </Link>
            </li>
          ))}
        </ol>
      </Clock>
    </section>
  );
}
