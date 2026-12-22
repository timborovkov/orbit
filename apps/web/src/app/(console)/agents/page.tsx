import { AgentDirectory } from '@/app/agent-directory';
import { CreateAgent } from '@/app/create-agent';
import { PageHeading } from '@/components/page-heading';
import { formatRelativeTime } from '@/lib/format';
import { getAgentDirectory } from '@/lib/server/workspace-queries';

export default async function AgentsPage() {
  const { team, presets } = await getAgentDirectory();
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <PageHeading title="All agents" action={<CreateAgent templates={presets} />} />
      <AgentDirectory
        agents={team.map(({ lastWorkedAt, ...agent }) => ({
          ...agent,
          lastWorked: lastWorkedAt && formatRelativeTime(lastWorkedAt),
        }))}
      />
    </main>
  );
}
