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
};

export function AgentRoster({ agents }: { agents: AgentSummary[] }) {
  if (!agents.length)
    return (
      <div className="roster-empty">
        <Bot size={26} aria-hidden="true" />
        <h3>No agents yet</h3>
        <p>Create an agent to define its mission. New agents start in Shadow mode.</p>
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
