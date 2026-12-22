import { Plug } from 'lucide-react';

import { ConnectedToolPanel } from '@/components/connected-tool-panel';
import { EmptyState } from '@/components/empty-state';
import { LibraryHeading } from '@/components/library-heading';
import { ListRows } from '@/components/list-row';
import { ListSearch } from '@/components/list-search';
import { matchesQuery, searchText, toolWords } from '@/lib/library-display';
import { listMcpConnections } from '@/lib/server/mcp-queries';

export const dynamic = 'force-dynamic';

export default async function McpConnectionsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const [{ items }, search] = await Promise.all([listMcpConnections(), searchParams]);
  const query = searchText(search.q);
  const visible = items.filter(({ name, url, toolAllowlist }) =>
    matchesQuery(query, [
      name,
      url,
      ...(toolAllowlist ?? []).flatMap((tool) => [tool.name, toolWords(tool.name)]),
    ]),
  );
  return (
    <>
      <LibraryHeading
        title="Connected tools"
        description="Other systems agents can look things up in. Give them to an agent in its Abilities."
        action={<ConnectedToolPanel />}
      />
      {items.length > 0 && (
        <ListSearch action="/mcp" label="Search connected tools" query={query} />
      )}
      {!items.length && (
        <EmptyState icon={<Plug />} title="Nothing connected yet">
          Connect a system once, then choose which agents may use it.
        </EmptyState>
      )}
      {items.length > 0 && !visible.length && <EmptyState>Nothing matches “{query}”.</EmptyState>}
      {visible.length > 0 && (
        <ListRows label="Connected tools">
          {visible.map(({ id, name, url, transport, toolAllowlist, hasHeaders, agents }) => (
            <li key={id}>
              <ConnectedToolPanel
                connection={{
                  id,
                  name,
                  url,
                  transport,
                  tools: toolAllowlist ?? [],
                  hasHeaders,
                  agents,
                }}
              />
            </li>
          ))}
        </ListRows>
      )}
    </>
  );
}
