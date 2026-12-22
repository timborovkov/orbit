'use client';

import { useRef } from 'react';

import { Plus } from 'lucide-react';

import { removeMcpConnection, saveMcpConnection } from '@/actions/mcp';
import { ConfirmButton } from '@/components/confirm-button';
import { ConnectedToolFields, type FoundTools } from '@/components/connected-tool-fields';
import { EditPanel } from '@/components/edit-panel';
import { ListRow } from '@/components/list-row';
import { Button } from '@/components/ui/button';
import { toolList, toolWords, usedBy } from '@/lib/library-display';
import type { McpAllowedTool } from '@/lib/mcp-allowlist';
import { slugifyTitle } from '@/lib/slug';

export interface ConnectedTool {
  id: string;
  name: string;
  url: string;
  transport: 'http' | 'sse';
  tools: McpAllowedTool[];
  hasHeaders: boolean;
  agents: { id: string; name: string }[];
}

const slug = /^[a-z0-9][a-z0-9_-]{0,79}$/;

/** Connects a server of tools, or shows one: whether it answers, what it can do and who uses it. */
export function ConnectedToolPanel({ connection }: { connection?: ConnectedTool }) {
  const found = useRef<FoundTools>(new Map());
  const usable = connection?.tools.filter(({ readOnly }) => readOnly) ?? [];
  return (
    <EditPanel
      title={connection ? toolWords(connection.name) : 'Add connected tools'}
      description={
        connection ? undefined : 'A server that speaks MCP. Its provider gives you the address.'
      }
      saveLabel={connection ? 'Save' : 'Add'}
      onOpenChange={() => {
        found.current = new Map();
      }}
      action={async (form) => {
        const name = (form.get('name') as string).trim();
        form.set('name', slug.test(name) ? name : slugifyTitle(name));
        // A tool that was allowed before Orbit kept its definition takes the one just read.
        const tools = JSON.parse(form.get('toolAllowlist') as string) as McpAllowedTool[];
        form.set(
          'toolAllowlist',
          JSON.stringify(
            tools.map((tool) => ({
              ...tool,
              fingerprint: tool.fingerprint ?? found.current.get(tool.name)?.fingerprint,
            })),
          ),
        );
        const result = await saveMcpConnection(form);
        return result.error ? result : { message: connection ? 'Saved' : 'Connected' };
      }}
      trigger={
        connection ? (
          <ListRow
            title={toolWords(connection.name)}
            note={
              usable.length
                ? toolList(usable.map(({ name }) => name))
                : 'No tool is switched on, so agents cannot use it yet.'
            }
            state={usedBy(connection.agents)}
          />
        ) : (
          <Button type="button">
            <Plus size={16} aria-hidden="true" />
            Add connected tools
          </Button>
        )
      }
      aside={
        connection && (
          <ConfirmButton
            title="Disconnect these tools?"
            description={
              connection.agents.length
                ? `${connection.agents.map(({ name }) => name).join(', ')} can no longer use “${toolWords(connection.name)}”.`
                : `“${toolWords(connection.name)}” is removed with its saved key. No agent uses it.`
            }
            confirmLabel="Disconnect"
            pendingLabel="Disconnecting…"
            action={removeMcpConnection}
            fields={{ connectionId: connection.id }}
          >
            Disconnect
          </ConfirmButton>
        )
      }
    >
      <ConnectedToolFields connection={connection} found={found} />
    </EditPanel>
  );
}
