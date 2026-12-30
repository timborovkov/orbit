import { AgentDirectory } from '@/app/agent-directory';
import { AgentRoster } from '@/app/agent-roster';
import { CreateAgent } from '@/app/create-agent';
import { Clock } from '@/app/moment';
import { Group } from '@/components/group';
import { PageHeading } from '@/components/page-heading';
import { getAgentDirectory } from '@/lib/server/workspace-queries';

export default async function AgentsPage() {
  const { team, archived, presets } = await getAgentDirectory();
  const now = new Date().toISOString();
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <PageHeading title="All agents" action={<CreateAgent templates={presets} />} />
      <Clock now={now}>
        <AgentDirectory agents={team} />
        {archived.length > 0 && (
          <Group title="Archived">
            <AgentRoster agents={archived} signals={false} />
          </Group>
        )}
      </Clock>
    </main>
  );
}
