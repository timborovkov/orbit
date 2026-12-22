import Link from 'next/link';

import { Bot, ChevronRight } from 'lucide-react';

import { AgentAvatar } from '@/app/agent-avatar';
import { lifecycleLabels, type LifecycleState } from '@/lib/lifecycle';

export type AgentSummary = {
  id: string;
  name: string;
  mission: string;
  pictureKey: string | null;
  lifecycle: LifecycleState;
  pendingApprovals: number;
  recentFailures: number;
  /** Why its last step failed. */
  problem: string | null;
  /** Formatted on the server so the first client render matches it. */
  lastWorked: string | null;
};

export function AgentRoster({
  agents,
  signals = true,
}: {
  agents: AgentSummary[];
  /** Say on each row what waits on the administrator, where nothing else on the page does. */
  signals?: boolean;
}) {
  if (!agents.length)
    return (
      <div className="roster-empty">
        <Bot size={26} aria-hidden="true" />
        <h3>No agents yet</h3>
        <p>
          Create one and tell it what you want done. It practises first, so nothing goes out until
          you say so.
        </p>
      </div>
    );
  return (
    <ul className="agent-roster">
      {agents.map((agent) => (
        <li key={agent.id}>
          <AgentAvatar
            id={agent.id}
            name={agent.name}
            pictureKey={agent.pictureKey}
            className="roster-avatar"
          />
          <div className="roster-copy">
            <h3>
              <Link href={`/agents/${agent.id}`}>
                <bdi>{agent.name}</bdi>
              </Link>
            </h3>
            <p>{agent.mission}</p>
            <div className="roster-signals">
              {signals && agent.pendingApprovals > 0 && (
                <Link href={`/agents/${agent.id}?tab=approvals`} data-tone="attention">
                  {agent.pendingApprovals} waiting for you
                </Link>
              )}
              {signals && agent.problem && (
                <Link href={`/agents/${agent.id}?tab=log`} data-tone="danger">
                  Ran into a problem
                </Link>
              )}
              {signals && agent.recentFailures > 0 && (
                <Link href={`/agents/${agent.id}?tab=history`} data-tone="danger">
                  {agent.recentFailures} failed in the last 24 hours
                </Link>
              )}
              <span>
                {agent.lastWorked ? `Last worked ${agent.lastWorked}` : 'Has not worked yet'}
              </span>
            </div>
          </div>
          <span className="lifecycle-pill" data-state={agent.lifecycle}>
            <i />
            {lifecycleLabels[agent.lifecycle]}
          </span>
          <ChevronRight className="roster-chevron" size={15} aria-hidden="true" />
        </li>
      ))}
    </ul>
  );
}
