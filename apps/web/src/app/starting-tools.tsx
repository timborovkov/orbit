'use client';

import { useState } from 'react';

import { saveStartingTools } from '@/actions/tool-access';
import { useHydrated } from '@/app/use-hydrated';
import { WorkspaceForm } from '@/app/workspace-form';
import { ChoiceSelect } from '@/components/ui/choice-select';
import type { ToolDefaults } from '@/lib/starting-tools';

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
  const hydrated = useHydrated();
  const [draft, setDraft] = useState(() => ({
    grant: initial.grant.filter((id) => Object.hasOwn(options, id)),
    remove: initial.remove.filter((id) => Object.hasOwn(options, id)),
  }));
  const removed = new Set(draft.remove),
    granted = new Set(draft.grant),
    inherited = new Set(workspaceGrant);
  return (
    <WorkspaceForm
      action={saveStartingTools}
      label="Save starting tools"
      saveState
      saveHint="Applies when a new agent is created."
    >
      {template && <input type="hidden" name="template" value={template} />}
      <input type="hidden" name="revision" value={revision} />
      <input type="hidden" name="defaults" value={JSON.stringify(draft)} />
      <div className="grid gap-2 sm:grid-cols-2">
        {Object.entries(options).map(([id, label]) => (
          <label
            key={id}
            className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm"
          >
            {label}
            <ChoiceSelect
              className="w-auto"
              disabled={!hydrated}
              value={removed.has(id) ? 'remove' : granted.has(id) ? 'grant' : ''}
              onValueChange={(value) =>
                setDraft({
                  grant: [
                    ...draft.grant.filter((v) => v !== id),
                    ...(value === 'grant' ? [id] : []),
                  ],
                  remove: [
                    ...draft.remove.filter((v) => v !== id),
                    ...(value === 'remove' ? [id] : []),
                  ],
                })
              }
              options={[
                {
                  value: '',
                  label: template ? 'Inherit · ' + (inherited.has(id) ? 'on' : 'off') : 'Off',
                },
                { value: 'grant', label: 'Grant' },
                ...(template ? [{ value: 'remove', label: 'Exclude' }] : []),
              ]}
            />
          </label>
        ))}
      </div>
    </WorkspaceForm>
  );
}
