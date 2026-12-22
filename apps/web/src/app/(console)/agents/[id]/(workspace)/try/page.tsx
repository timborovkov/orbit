import { notFound } from 'next/navigation';

import { PlaygroundChat } from '@/app/playground-chat';
import { canStartSession } from '@/lib/lifecycle';
import { getAgent } from '@/lib/server/agent-queries';
import { listTries } from '@/lib/server/session-queries';
import { versionSummaries } from '@/lib/server/version-refs';

/** Try it out: nothing the agent does here reaches anyone. */
export default async function AgentTryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [view, versions, tries] = await Promise.all([
    getAgent(id),
    versionSummaries(id),
    listTries(id),
  ]);
  if (!view) notFound();
  const { agent, current } = view;
  return (
    <section id="simulation" className="playground-panel">
      <PlaygroundChat
        key={id}
        agentId={id}
        agentName={agent.name}
        canSimulate={canStartSession(agent.lifecycle)}
        lifecycle={agent.lifecycle}
        versions={versions}
        currentConfigurationId={agent.pinnedConfigurationId ?? current.id}
        tries={tries}
      />
    </section>
  );
}
