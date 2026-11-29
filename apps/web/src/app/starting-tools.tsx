'use client';

import { useState } from 'react';

import { saveStartingTools } from '@/actions/tool-access';
import { ExceptionEditor } from '@/app/tool-exceptions';
import { useHydrated } from '@/app/use-hydrated';
import { WorkspaceForm } from '@/app/workspace-form';
import { startingTools } from '@/lib/starting-tools';
import {
  describeException,
  emptyToolDefaults,
  exceptionKey,
  resolveStartingAccess,
  type ToolDefaults,
} from '@/lib/tool-access';

export function StartingTools({
  options,
  initial,
  workspace = emptyToolDefaults,
  template,
  revision,
}: {
  options: Record<string, string>;
  initial: ToolDefaults;
  workspace?: ToolDefaults;
  template?: string;
  revision: number;
}) {
  const hydrated = useHydrated();
  const [draft, setDraft] = useState(() => ({
    ...initial,
    grant: initial.grant.filter((id) => Object.hasOwn(options, id)),
    remove: initial.remove.filter((id) => Object.hasOwn(options, id)),
  }));
  const removed = new Set(draft.remove),
    granted = new Set(draft.grant),
    inherited = new Set(workspace.grant);
  const effective = resolveStartingAccess(workspace, draft);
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
            <select
              disabled={!hydrated}
              value={removed.has(id) ? 'remove' : granted.has(id) ? 'grant' : ''}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  grant: [
                    ...draft.grant.filter((v) => v !== id),
                    ...(e.target.value === 'grant' ? [id] : []),
                  ],
                  remove: [
                    ...draft.remove.filter((v) => v !== id),
                    ...(e.target.value === 'remove' ? [id] : []),
                  ],
                })
              }
            >
              <option value="">
                {template ? 'Inherit · ' + (inherited.has(id) ? 'on' : 'off') : 'Off'}
              </option>
              <option value="grant">Grant</option>
              {template && <option value="remove">Exclude</option>}
            </select>
          </label>
        ))}
      </div>
      <h3 className="my-3">Flow exceptions</h3>
      <ExceptionEditor
        labels={options}
        tools={effective.enabledTools}
        rules={draft.exceptions}
        onChange={(exceptions) => setDraft({ ...draft, exceptions })}
      />
      {workspace.exceptions.map((rule) => (
        <label key={exceptionKey(rule)} className="flex gap-2 text-sm">
          <input
            type="checkbox"
            disabled={!hydrated}
            checked={!draft.removeExceptions.some((r) => exceptionKey(r) === exceptionKey(rule))}
            onChange={(e) =>
              setDraft({
                ...draft,
                removeExceptions: e.target.checked
                  ? draft.removeExceptions.filter((r) => exceptionKey(r) !== exceptionKey(rule))
                  : [...draft.removeExceptions, rule],
              })
            }
          />
          Inherit {startingTools[rule.tool] ?? rule.tool} exception · {describeException(rule)}
        </label>
      ))}
    </WorkspaceForm>
  );
}
