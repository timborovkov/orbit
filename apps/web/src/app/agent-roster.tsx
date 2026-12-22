import Link from 'next/link';

import { AgentAvatar } from '@/app/agent-avatar';
import { AgentNow, type AgentWork } from '@/app/agent-now';
import { agentLinks } from '@/lib/agent-links';
import { lifecycleLabels, type LifecycleState } from '@/lib/lifecycle';

export interface AgentSummary {
  id: string;
  name: string;
  mission: string;
  pictureKey: string | null;
  lifecycle: LifecycleState;
  pendingApprovals: number;
  recentFailures: number;
  /** Why its last step failed, until a later one works. */
  problem: string | null;
  /** The X account that no longer lets Orbit in. */
  xReconnect: string | null;
  work: AgentWork | null;
}

/** One line for each agent: who it is, what it is doing and whether it may send. */
export function AgentRoster({
  agents,
  signals = true,
}: {
  agents: AgentSummary[];
  /** Say on each row what waits on the administrator, where nothing else on the page does. */
  signals?: boolean;
}) {
  return (
    <ul className="agent-roster" role="list">
      {agents.map((agent) => {
        const waiting = signals ? agent.pendingApprovals : 0;
        const troubled = signals && (agent.problem ?? agent.xReconnect ?? agent.recentFailures);
        return (
          <li key={agent.id}>
            <AgentAvatar
              id={agent.id}
              name={agent.name}
              pictureKey={agent.pictureKey}
              className="roster-avatar"
            />
            <h3>
              <Link href={agentLinks.today(agent.id)}>
                <bdi>{agent.name}</bdi>
              </Link>
            </h3>
            <p>
              <AgentNow lifecycle={agent.lifecycle} work={agent.work} />
            </p>
            {(waiting > 0 || Boolean(troubled)) && (
              <Link className="roster-signal" href={agentLinks.today(agent.id, 'needs-you')}>
                {waiting > 0 ? `${waiting} waiting for you` : 'Needs fixing'}
              </Link>
            )}
            <span className="lifecycle-pill" data-state={agent.lifecycle}>
              <i />
              {lifecycleLabels[agent.lifecycle]}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
