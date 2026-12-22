'use client';

import { useLayoutEffect, useRef, useState } from 'react';

import { templateSections as groups } from '@/app/agent-settings-sections';
import { XSearchFields } from '@/app/discovery-fields';
import { type ModelEditorOptions, ModelProfilesEditor } from '@/app/model-profiles-editor';
import { WorkspaceField } from '@/app/workspace-field';
import { configFields, discoverySettings, type StoredAgentConfig } from '@/lib/runtime/config';
import { modelProfiles } from '@/lib/runtime/model-profiles';
import { configuredXQueries } from '@/lib/runtime/x/search-query';

const definitions = new Map<string, (typeof configFields)[number]>(
  configFields.map((field) => [field[0], field]),
);

const fieldGuidance: Partial<Record<(typeof configFields)[number][0], string>> = {
  name: 'The name shown in the agent directory.',
  role: 'Give the agent a job title, such as customer support specialist.',
  mission: 'Describe the outcome. For example, help customers resolve billing questions.',
  personality: 'Describe how replies should sound. For example, be warm, direct and brief.',
  instructions: 'Describe the steps to follow and when to ask a person for help.',
  engagementCriteria: 'Describe which messages are worth acting on and which to skip.',
};

/** Every default a template passes on, in one form. */
export function TemplateFields({
  config,
  prefix,
  modelOptions,
}: {
  config: StoredAgentConfig;
  modelOptions: ModelEditorOptions;
  prefix: string;
}) {
  const [active, setActive] = useState('identity');
  const invalidField = useRef<HTMLInputElement | HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const field = invalidField.current;
    if (field?.closest<HTMLElement>('[data-config-section]')?.dataset.configSection !== active)
      return;
    invalidField.current = null;
    field?.focus();
    field?.reportValidity();
  }, [active]);

  const discovery = discoverySettings(config);
  return (
    <div
      className="config-editor"
      onInvalidCapture={(event) => {
        const field = event.target;
        if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
        if (field !== field.form?.querySelector('input:invalid, textarea:invalid, select:invalid'))
          return;
        const panel = field.closest<HTMLElement>('[data-config-section]');
        if (!panel?.dataset.configSection) return;
        const needsReveal = panel.hidden || Boolean(field.closest('details:not([open])'));
        if (!needsReveal) return;
        event.preventDefault();
        for (const details of panel.querySelectorAll('details')) {
          if (details.contains(field)) details.open = true;
        }
        if (panel.hidden) {
          invalidField.current = field;
          setActive(panel.dataset.configSection);
          return;
        }
        requestAnimationFrame(() => {
          field.focus();
          field.reportValidity();
        });
      }}
    >
      <nav className="config-sections" aria-label="Configuration sections">
        {groups.map((group) => (
          <button
            key={group.id}
            type="button"
            aria-pressed={active === group.id}
            aria-controls={`${prefix}-${group.id}-panel`}
            onClick={() => {
              setActive(group.id);
            }}
          >
            <group.icon size={16} aria-hidden="true" />
            <span>
              {group.title} <small>{group.summary}</small>
            </span>
          </button>
        ))}
      </nav>
      <div className="config-fields-body">
        {groups.map((group) => (
          <section
            key={group.id}
            id={`${prefix}-${group.id}-panel`}
            data-config-section={group.id}
            data-config-title={group.title}
            className="config-field-panel"
            hidden={active !== group.id}
            aria-labelledby={`${prefix}-${group.id}-title`}
          >
            <div className="editor-section-heading">
              <h2 tabIndex={-1} id={`${prefix}-${group.id}-title`}>
                {group.title}
              </h2>
              <p className="muted">{group.description}</p>
            </div>
            {group.id === 'discovery' ? (
              <XSearchFields
                key={JSON.stringify([discovery, config.xSearchQuerySettings])}
                prefix={prefix}
                initialQueries={configuredXQueries(config)}
                initialPaused={discovery.paused}
                initialMaxPosts={discovery.maxPosts}
                initialFilters={discovery.filters}
              />
            ) : group.id === 'models' ? (
              <ModelProfilesEditor initial={modelProfiles(config)} options={modelOptions} />
            ) : (
              <div className={`editor-fields editor-fields-${group.id}`}>
                {group.fields.map((key) => {
                  const definition = definitions.get(key);
                  if (!definition) return null;
                  const [name, label] = definition;
                  return (
                    <WorkspaceField
                      key={name}
                      id={`${prefix}-${name}`}
                      name={name}
                      label={label}
                      initialValue={config[name]}
                      markdown={name !== 'role'}
                      compactMarkdown={name === 'personality'}
                      description={fieldGuidance[name]}
                      maxLength={name === 'mission' ? 2000 : 12000}
                    />
                  );
                })}
              </div>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
