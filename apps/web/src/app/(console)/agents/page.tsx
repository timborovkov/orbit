import { AgentDirectory } from '@/app/agent-directory';
import { CreateAgent } from '@/app/create-agent';
import { Clock } from '@/app/moment';
import { PageHeading } from '@/components/page-heading';
import { getAgentDirectory } from '@/lib/server/workspace-queries';

export default async function AgentsPage() {
  const { team, presets } = await getAgentDirectory();
  return (
    <main className="workspace-main daily-page" id="main" tabIndex={-1}>
      <PageHeading title="All agents" action={<CreateAgent templates={presets} />} />
      <Clock now={new Date().toISOString()}>
        <AgentDirectory agents={team} />
      </Clock>
    </main>
  );
}
