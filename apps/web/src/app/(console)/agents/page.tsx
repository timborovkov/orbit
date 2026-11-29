import { AgentDirectory } from '@/app/agent-directory';
import { CreateAgent } from '@/app/create-agent';
import { getAgentDirectory } from '@/lib/server/workspace-queries';

export default async function AgentsPage() {
  const { team, presets } = await getAgentDirectory();
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <div className="page-heading">
        <div>
          <h1>Agents</h1>
          <p className="muted">Find an agent to manage its work, configuration and access.</p>
        </div>
        <CreateAgent templates={presets} />
      </div>
      <AgentDirectory agents={team} />
    </main>
  );
}
