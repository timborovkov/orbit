import { McpLibrary } from '@/components/mcp-library';
import { listMcpConnections } from '@/lib/server/mcp-queries';
import { listAgentOptions } from '@/lib/server/workspace-queries';

export const dynamic = 'force-dynamic';

export default async function McpConnectionsPage() {
  const [{ items }, agents] = await Promise.all([listMcpConnections(), listAgentOptions()]);
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <McpLibrary
        agents={agents}
        items={items.map((connection) => ({
          id: connection.id,
          name: connection.name,
          url: connection.url,
          transport: connection.transport,
          toolAllowlist: connection.toolAllowlist,
          hasHeaders: connection.hasHeaders,
          agentCount: connection.agentCount,
          updatedAt: connection.updatedAt.toISOString(),
        }))}
      />
    </main>
  );
}
