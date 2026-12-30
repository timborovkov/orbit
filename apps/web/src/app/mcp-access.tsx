import Link from 'next/link';

import { saveAgentMcpConnection } from '@/actions/mcp';
import { AbilityPlace } from '@/app/ability-place';
import { AbilityRow } from '@/app/ability-row';
import { CheckField } from '@/app/routine-fields';
import { EditRow } from '@/components/edit-row';
import { Button } from '@/components/ui/button';
import type { FormValues } from '@/lib/form-values';
import type { AgentMcpSelection } from '@/lib/mcp-allowlist';

export interface McpAccessConnection {
  id: string;
  name: string;
  url: string;
  revision: string;
  readOnlyTools: string[];
}

function toolsLine(all: string[], chosen: string[]) {
  if (!all.length) return 'It has no tools the agent can use yet';
  if (!chosen.length) return 'Choose which tools it may use';
  if (chosen.length < all.length) return `${chosen.length} of ${all.length} tools`;
  return all.length === 1 ? '1 tool' : `All ${all.length} tools`;
}

/** Tools from outside Orbit, which the agent may only read from. */
export function McpPlace({
  agentId,
  connections,
  selections,
}: {
  agentId: string;
  connections: McpAccessConnection[];
  selections: AgentMcpSelection[];
}) {
  const attached = new Map(
    selections.map(({ connectionId, toolNames }) => [connectionId, new Set(toolNames)]),
  );
  return (
    <AbilityPlace
      id="tools"
      title="Connected tools"
      unused={connections.length ? undefined : 'Read from your other systems'}
      setUp={
        <Button asChild size="sm" variant="outline">
          <Link href="/mcp">Connect a tool</Link>
        </Button>
      }
      action={
        <Link className="person-source-link" href="/mcp">
          All connections
        </Link>
      }
    >
      {connections.map(({ id, name, url, revision, readOnlyTools }) => {
        const tools = attached.get(id);
        const chosen = readOnlyTools.filter((tool) => tools?.has(tool));
        const values: FormValues = [
          ['agentId', agentId],
          ['connectionId', id],
          ['revision', revision],
        ];
        return (
          <AbilityRow
            key={id}
            id={id}
            title={name}
            description={url}
            line={tools && toolsLine(readOnlyTools, chosen)}
            problem={Boolean(tools && !chosen.length)}
            choice={{
              value: String(Boolean(tools)),
              options: [
                { value: 'false', label: 'Off' },
                {
                  value: 'true',
                  label: 'On',
                  // Each of these was marked as only reading when the tool was connected.
                  values: readOnlyTools.map((tool) => ['toolName', tool]),
                },
              ],
              name: 'enabled',
              values,
              action: saveAgentMcpConnection,
            }}
          >
            {tools && readOnlyTools.length > 0 ? (
              <div className="group-surface">
                <EditRow
                  key={chosen.join('\n')}
                  label="Tools it may use"
                  value={chosen.length ? chosen.join(', ') : 'None'}
                  unset={!chosen.length}
                  values={values}
                  action={saveAgentMcpConnection}
                >
                  <fieldset className="check-list">
                    <legend className="sr-only">{name} read-only tools</legend>
                    {readOnlyTools.map((tool) => (
                      <CheckField key={tool} name="toolName" value={tool} checked={tools.has(tool)}>
                        {tool}
                      </CheckField>
                    ))}
                  </fieldset>
                </EditRow>
              </div>
            ) : (
              <p className="muted">
                {readOnlyTools.length
                  ? `Switched on, it may use ${readOnlyTools.join(', ')}.`
                  : 'Mark the tools an agent may read from first.'}{' '}
                <Link className="person-source-link" href="/mcp">
                  Open connections
                </Link>
              </p>
            )}
          </AbilityRow>
        );
      })}
    </AbilityPlace>
  );
}
