'use client';

import { useId, useState } from 'react';

import { saveStartingTools } from '@/actions/tool-access';
import { Price } from '@/app/price';
import { EditRow } from '@/components/edit-row';
import { Input } from '@/components/ui/input';
import type { ToolDefaults } from '@/lib/starting-tools';
import { groupTools, sharedPrice, toolPrice } from '@/lib/tool-prices';

/** What a new agent may do from the start. A template adds to the workspace or leaves out. */
export function StartingTools({
  options,
  initial,
  workspaceGrant = [],
  template,
  revision,
}: {
  options: Record<string, string>;
  initial: ToolDefaults;
  workspaceGrant?: string[];
  template?: string;
  revision: number;
}) {
  const on = Object.entries(options)
    .filter(([id]) => startsWith(initial, workspaceGrant, id))
    .map(([, label]) => label);
  return (
    <EditRow
      label="Starting abilities"
      value={
        on.length
          ? `${on.slice(0, 3).join(', ')}${on.length > 3 ? ` and ${on.length - 3} more` : ''}`
          : 'None'
      }
      unset={!on.length}
      description={
        template
          ? 'Only for agents created from now on. The rest follows the workspace.'
          : 'Every template starts from these. Only for agents created from now on.'
      }
      size="wide"
      action={saveStartingTools}
    >
      {template && <input type="hidden" name="template" value={template} />}
      <input type="hidden" name="revision" value={revision} />
      <ToolChoice options={options} initial={initial} workspaceGrant={workspaceGrant} />
    </EditRow>
  );
}

const startsWith = ({ grant, remove }: ToolDefaults, workspaceGrant: string[], id: string) =>
  !remove.includes(id) && (grant.includes(id) || workspaceGrant.includes(id));

function ToolChoice({
  options,
  initial,
  workspaceGrant,
}: {
  options: Record<string, string>;
  initial: ToolDefaults;
  workspaceGrant: string[];
}) {
  const id = useId();
  const [draft, setDraft] = useState(() => ({
    grant: initial.grant.filter((tool) => Object.hasOwn(options, tool)),
    remove: initial.remove.filter((tool) => Object.hasOwn(options, tool)),
  }));
  const [search, setSearch] = useState('');
  const visible = Object.keys(options).filter((tool) =>
    options[tool].toLowerCase().includes(search.trim().toLowerCase()),
  );

  function change(tool: string, wanted: boolean) {
    const inherited = workspaceGrant.includes(tool);
    const grant = draft.grant.filter((other) => other !== tool);
    const remove = draft.remove.filter((other) => other !== tool);
    if (wanted && !inherited) grant.push(tool);
    if (!wanted && inherited) remove.push(tool);
    setDraft({ grant, remove });
  }

  return (
    <>
      <input type="hidden" name="defaults" value={JSON.stringify(draft)} />
      <Input
        type="search"
        aria-label="Find an ability"
        placeholder="Find an ability"
        value={search}
        onChange={(event) => {
          setSearch(event.target.value);
        }}
        onKeyDown={(event) => {
          // Enter here looks something up. It must not save the panel.
          if (event.key === 'Enter') event.preventDefault();
        }}
      />
      {groupTools(visible).map(({ title, tools }) => {
        const shared = sharedPrice(tools);
        return (
          <section key={title} className="tool-group" aria-label={title}>
            <h3>
              {title} <Price of={shared} />
            </h3>
            {tools.map((tool) => (
              <label key={tool} className="check-field" htmlFor={`${id}-${tool}`}>
                <input
                  id={`${id}-${tool}`}
                  type="checkbox"
                  checked={startsWith(draft, workspaceGrant, tool)}
                  onChange={(event) => {
                    change(tool, event.target.checked);
                  }}
                />
                {options[tool]} {!shared && <Price of={toolPrice(tool)} />}
              </label>
            ))}
          </section>
        );
      })}
      {!visible.length && <p className="muted">Nothing is called that.</p>}
    </>
  );
}
