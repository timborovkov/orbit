'use client';

import { useState } from 'react';

import { saveStartingTools } from '@/actions/tool-access';
import { PriceBadge } from '@/app/price-badge';
import { ExceptionEditor } from '@/app/tool-exceptions';
import { useHydrated } from '@/app/use-hydrated';
import { WorkspaceForm } from '@/app/workspace-form';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { startingTools } from '@/lib/starting-tools';
import {
  describeException,
  emptyToolDefaults,
  exceptionKey,
  resolveStartingAccess,
  type ToolDefaults,
} from '@/lib/tool-access';
import { groupTools, sharedPrice, toolPrice } from '@/lib/tool-prices';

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
      <div className="starting-tools">
        {groupTools(Object.keys(options)).map(({ title, tools }) => {
          const price = sharedPrice(tools);
          return (
            <section key={title} aria-label={title}>
              <div className="badged-title">
                <h3>{title}</h3>
                <PriceBadge price={price} />
              </div>
              <ul className="price-list" role="list">
                {tools.map((id) => (
                  <li key={id}>
                    <div className="badged-title">
                      <span>{options[id]}</span>
                      {!price && <PriceBadge price={toolPrice(id)} />}
                    </div>
                    <ChoiceSelect
                      aria-label={options[id]}
                      disabled={!hydrated}
                      value={removed.has(id) ? 'remove' : granted.has(id) ? 'grant' : ''}
                      onValueChange={(value) =>
                        setDraft({
                          ...draft,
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
                          label: template
                            ? 'Inherit · ' + (inherited.has(id) ? 'on' : 'off')
                            : 'Off',
                        },
                        { value: 'grant', label: 'Grant' },
                        ...(template ? [{ value: 'remove', label: 'Exclude' }] : []),
                      ]}
                    />
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      {(effective.enabledTools.length > 0 || draft.exceptions.length > 0) && (
        <section className="starting-blocks" aria-label="Blocked tools">
          <h3>Blocked tools</h3>
          <ExceptionEditor
            labels={options}
            tools={effective.enabledTools}
            rules={draft.exceptions}
            onChange={(exceptions) => setDraft({ ...draft, exceptions })}
          />
        </section>
      )}
      {workspace.exceptions.map((rule) => (
        <label key={exceptionKey(rule)} className="flex gap-2 px-5 pb-3 text-sm">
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
          Inherit {startingTools[rule.tool] ?? rule.tool} block · {describeException(rule)}
        </label>
      ))}
    </WorkspaceForm>
  );
}
