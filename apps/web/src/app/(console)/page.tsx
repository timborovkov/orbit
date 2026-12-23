import Link from 'next/link';

import { Bot, CircleCheck } from 'lucide-react';

import { setGlobalPause } from '@/actions/controls';
import { AgentRoster } from '@/app/agent-roster';
import { type Attention, AttentionRow } from '@/app/attention-row';
import { DecisionList } from '@/app/decision-list';
import { Clock, Moment } from '@/app/moment';
import { repliesToPost } from '@/app/replies-to-post';
import { SendingNotice } from '@/app/sending-notice';
import { EmptyState } from '@/components/empty-state';
import { Group } from '@/components/group';
import { PageHeading } from '@/components/page-heading';
import { Button } from '@/components/ui/button';
import { SubmitButton } from '@/components/ui/submit-button';
import { agentLinks } from '@/lib/agent-links';
import { getPendingApprovalCount, getUrgentRequests } from '@/lib/server/approval-queries';
import { countRepliesToPost } from '@/lib/server/manual-x-reply-reviews';
import { getComingUp } from '@/lib/server/routine-board';
import { getAgentDirectory, getGlobalPause } from '@/lib/server/workspace-queries';

const decisionsShown = 3;
const agentsShown = 8;

type Team = Awaited<ReturnType<typeof getAgentDirectory>>['team'];

/** Agents share one X balance, so one line speaks for all of them. */
function unpaid(team: Team): Attention[] {
  const names = team.filter(({ xUnpaid }) => xUnpaid);
  return names.length
    ? [
        {
          id: 'x-credits',
          text: `X API credits have run out, which stops ${names.map(({ name }) => name).join(', ')} on X`,
          action: 'See more',
          href: agentLinks.abilities(names[0].id, 'x'),
        },
      ]
    : [];
}

/** What stops an agent, or what it could not do, one line for each. */
function problems(team: Team): Attention[] {
  return team.flatMap(({ id, name, recentFailures, problem, xReconnect }) => [
    ...(xReconnect
      ? [
          {
            id: `${id}-x`,
            text: `${name} lost its X account @${xReconnect}`,
            action: 'Reconnect',
            href: agentLinks.abilities(id, 'x'),
          },
        ]
      : []),
    ...(problem
      ? [
          {
            id: `${id}-problem`,
            text: `${name} ran into a problem and will try again. ${problem}`,
            action: 'See what it did',
            href: agentLinks.activity(id),
          },
        ]
      : []),
    ...(recentFailures > 0
      ? [
          {
            id: `${id}-failures`,
            text: `${recentFailures} ${recentFailures === 1 ? 'piece' : 'pieces'} of ${name}’s work failed in the last 24 hours`,
            action: 'See what happened',
            href: agentLinks.history(id),
          },
        ]
      : []),
  ]);
}

/** Home: what needs a decision, what needs fixing, and what every agent is doing. */
export default async function Home() {
  const [{ team }, { paused }, urgent, waiting, comingUp, toPost] = await Promise.all([
    getAgentDirectory(),
    getGlobalPause(),
    getUrgentRequests(decisionsShown),
    getPendingApprovalCount(),
    getComingUp(),
    countRepliesToPost(),
  ]);
  const broken = [
    ...team.flatMap(({ id, name }) => repliesToPost(id, name, toPost.get(id))),
    ...unpaid(team),
    ...problems(team),
  ];
  if (!team.length)
    return (
      <main id="main" tabIndex={-1} className="workspace-main">
        <PageHeading title="Home" />
        <div className="group-surface">
          <EmptyState
            icon={<Bot size={26} />}
            title="No agents yet"
            action={
              <Button asChild>
                <Link href="/agents?new=1">New agent</Link>
              </Button>
            }
          >
            Create one and tell it what you want done. It practises first, so nothing goes out until
            you say so.
          </EmptyState>
        </div>
      </main>
    );
  const now = new Date().toISOString();
  return (
    <main id="main" tabIndex={-1} className="workspace-main">
      <PageHeading title="Home" />
      <Clock now={now}>
        {paused && <SendingNotice />}
        <Group
          title="Needs you"
          action={
            waiting > urgent.length && (
              <Link className="text-action" href="/approvals">
                See all {waiting} requests
              </Link>
            )
          }
        >
          {urgent.length > 0 && <DecisionList items={urgent} globalPaused={paused} />}
          {broken.map(({ id, ...problem }) => (
            <AttentionRow key={id} {...problem} />
          ))}
          {!urgent.length && !broken.length && (
            <p className="all-clear">
              <CircleCheck aria-hidden="true" size={16} />
              Nothing needs you right now.
            </p>
          )}
        </Group>
        <Group
          title="Agents"
          action={
            team.length > agentsShown && (
              <Link className="text-action" href="/agents">
                See all {team.length}
              </Link>
            )
          }
        >
          <AgentRoster signals={false} agents={team.slice(0, agentsShown)} />
        </Group>
        {comingUp.length > 0 && (
          <Group title="Coming up">
            <ol className="timeline" role="list">
              {comingUp.map((item) => (
                <li key={item.id}>
                  <Link className="timeline-row" href={item.href}>
                    <Moment at={item.at.toISOString()} />
                    <span>{item.text}</span>
                    <small>
                      {item.agent}
                      {item.practising && ', practising'}
                    </small>
                  </Link>
                </li>
              ))}
            </ol>
          </Group>
        )}
        {!paused && (
          <form action={setGlobalPause} className="sending-on">
            <p>Live agents send where you allowed it.</p>
            <input type="hidden" name="paused" value="true" />
            <SubmitButton size="sm" variant="ghost" pendingLabel="Pausing…">
              Pause all sending
            </SubmitButton>
          </form>
        )}
      </Clock>
    </main>
  );
}
