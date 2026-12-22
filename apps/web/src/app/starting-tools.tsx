'use client';

import { useState } from 'react';

import { saveStartingTools } from '@/actions/tool-access';
import { useHydrated } from '@/app/use-hydrated';
import { EditPanel } from '@/components/edit-panel';
import { SettingRow } from '@/components/setting-row';
import { ChoiceSelect } from '@/components/ui/choice-select';
import type { ToolDefaults } from '@/lib/starting-tools';

const known = (ids: string[], options: Record<string, string>) =>
  ids.filter((id) => Object.hasOwn(options, id));

function Choices({
  options,
  initial,
  inherited,
}: {
  options: Record<string, string>;
  initial: ToolDefaults;
  /** What every new agent gets, for a template that may differ from it. */
  inherited?: string[];
}) {
  const [draft, setDraft] = useState(() => ({
    grant: known(initial.grant, options),
    remove: known(initial.remove, options),
  }));
  const granted = new Set(draft.grant);
  const removed = new Set(draft.remove);
  const inherits = new Set(inherited);
  return (
    <>
      <input type="hidden" name="defaults" value={JSON.stringify(draft)} />
      <div className="starting-tools">
        {Object.entries(options).map(([id, label]) => (
          <div key={id}>
            <span>{label}</span>
            <ChoiceSelect
              aria-label={label}
              className="w-auto"
              value={removed.has(id) ? 'remove' : granted.has(id) ? 'grant' : ''}
              onValueChange={(value) => {
                const without = (ids: string[]) => ids.filter((other) => other !== id);
                setDraft({
                  grant: [...without(draft.grant), ...(value === 'grant' ? [id] : [])],
                  remove: [...without(draft.remove), ...(value === 'remove' ? [id] : [])],
                });
              }}
              options={[
                {
                  value: '',
                  label: inherited ? `As every agent (${inherits.has(id) ? 'on' : 'off'})` : 'Off',
                },
                { value: 'grant', label: 'On' },
                ...(inherited ? [{ value: 'remove', label: 'Off' }] : []),
              ]}
            />
          </div>
        ))}
      </div>
    </>
  );
}

/** Which tools a new agent has from the start, as one line that opens to change them. */
export function StartingTools({
  options,
  initial,
  workspaceGrant,
  template,
  revision,
}: {
  options: Record<string, string>;
  initial: ToolDefaults;
  /** Given for a template, which starts from what every agent gets. */
  workspaceGrant?: string[];
  template?: string;
  revision: number;
}) {
  const hydrated = useHydrated();
  const removed = new Set(initial.remove);
  const on = [
    ...new Set([...known(workspaceGrant ?? [], options), ...known(initial.grant, options)]),
  ]
    .filter((id) => !removed.has(id))
    .map((id) => options[id]);
  return (
    <EditPanel
      title="Starting tools"
      description="For agents you create from now on."
      action={saveStartingTools}
      trigger={
        <SettingRow
          label="Starting tools"
          value={on.length ? on.join(', ') : 'None'}
          unset={!on.length}
          disabled={!hydrated}
        />
      }
    >
      {template && <input type="hidden" name="template" value={template} />}
      <input type="hidden" name="revision" value={revision} />
      <Choices options={options} initial={initial} inherited={workspaceGrant} />
    </EditPanel>
  );
}
