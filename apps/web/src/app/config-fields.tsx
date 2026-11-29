'use client';

import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';

import { Cpu, Fingerprint, Radar, SlidersHorizontal } from 'lucide-react';

import { DiscoveryFields } from '@/app/discovery-fields';
import { WorkspaceField } from '@/app/workspace-field';
import { type AgentConfig, configFields, discoverySettings } from '@/lib/runtime/config';

const shortFields = new Set(['name', 'role', 'mainModel', 'evaluatorModel']);
const requiredFields = new Set(['name', 'mainModel', 'evaluatorModel']);
const definitions = new Map<string, (typeof configFields)[number]>(
  configFields.map((field) => [field[0], field]),
);

const groups = [
  {
    id: 'identity',
    title: 'Identity',
    icon: Fingerprint,
    summary: 'Profile and purpose',
    description: 'Give the agent a name and a goal it can work towards.',
    fields: ['name', 'role', 'mission', 'personality'],
  },
  {
    id: 'behaviour',
    title: 'Behaviour',
    icon: SlidersHorizontal,
    summary: 'Decisions and replies',
    description: 'Explain how the agent should act and which conversations deserve a response.',
    fields: ['instructions', 'engagementCriteria'],
  },
  {
    id: 'discovery',
    title: 'Discovery',
    icon: Radar,
    summary: 'Find posts on X',
    description:
      'Choose what to search for on X. Leave the queries empty to keep automatic searches off.',
    fields: [] as string[],
  },
  {
    id: 'models',
    title: 'Models',
    icon: Cpu,
    summary: 'Screen and respond',
    description:
      'Choose the OpenRouter models for screening incoming work and preparing a response. Both fields can use the same model ID.',
    fields: ['mainModel', 'evaluatorModel'],
  },
];
const fieldGuidance: Partial<Record<(typeof configFields)[number][0], string>> = {
  name: 'The name shown in the agent directory.',
  role: 'Give the agent a job title, such as customer support specialist.',
  mission: 'Describe the outcome. For example, help customers resolve billing questions.',
  personality: 'Describe how replies should sound. For example, be warm, direct and brief.',
  instructions: 'Describe the steps to follow and when to ask a person for help.',
  engagementCriteria: 'Describe which messages are worth acting on and which to skip.',
  mainModel: 'Enter the OpenRouter model ID used to prepare responses, such as openai/gpt-4o-mini.',
  evaluatorModel: 'Enter the OpenRouter model ID used to screen incoming items for relevance.',
};

export function ConfigFields({
  config,
  prefix,
  template = false,
  agentId,
  identityContent,
}: {
  config: AgentConfig;
  prefix: string;
  template?: boolean;
  agentId?: string;
  identityContent?: ReactNode;
}) {
  const requested = useSearchParams().get('config');
  const linkedSection = groups.find((group) => group.id === requested)?.id ?? 'identity';
  const [active, setActive] = useState(template ? 'identity' : linkedSection);
  const [lastLinkedSection, setLastLinkedSection] = useState(linkedSection);
  if (!template && linkedSection !== lastLinkedSection) {
    setLastLinkedSection(linkedSection);
    setActive(linkedSection);
  }

  const invalidField = useRef<HTMLInputElement | HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const field = invalidField.current;
    if (field?.closest<HTMLElement>('[data-config-section]')?.dataset.configSection !== active)
      return;
    invalidField.current = null;
    field?.focus();
    field?.reportValidity();
  }, [active]);

  function selectSection(id: string) {
    if (id === active) return;
    setActive(id);
    if (template) return;
    const url = new URL(window.location.href);
    url.searchParams.set('config', id);
    window.history.pushState(null, '', url);
  }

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
          selectSection(panel.dataset.configSection);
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
            aria-label={group.title}
            aria-controls={`${prefix}-${group.id}-panel`}
            onClick={() => {
              selectSection(group.id);
            }}
          >
            <group.icon size={16} aria-hidden="true" />
            <span>
              {group.title}
              <small>{group.summary}</small>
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
            className="config-field-panel"
            hidden={active !== group.id}
            aria-labelledby={`${prefix}-${group.id}-title`}
          >
            <div className="editor-section-heading">
              <h2 id={`${prefix}-${group.id}-title`}>{group.title}</h2>
              <p className="muted">
                {template && group.id === 'identity'
                  ? 'Set the role, mission and voice for new agents using this template.'
                  : group.description}
              </p>
            </div>
            {group.id === 'discovery' ? (
              <DiscoveryFields
                key={[
                  discovery.queries.join('\u0001'),
                  String(discovery.paused),
                  String(discovery.maxPosts),
                  String(discovery.filters.maxPostAgeHours),
                  String(discovery.filters.rules.length),
                ].join('|')}
                agentId={agentId}
                prefix={prefix}
                initialQueries={discovery.queries}
                initialPaused={discovery.paused}
                initialMaxPosts={discovery.maxPosts}
                initialFilters={discovery.filters}
              />
            ) : (
              <div className={`editor-fields editor-fields-${group.id}`}>
                {group.fields.map((key) => {
                  const definition = definitions.get(key);
                  if (!definition || (template && key === 'name')) return null;
                  const [name, label] = definition;
                  const short = shortFields.has(name);
                  return (
                    <WorkspaceField
                      key={name}
                      id={`${prefix}-${name}`}
                      name={name}
                      label={label}
                      initialValue={config[name as keyof AgentConfig] as string}
                      required={requiredFields.has(name)}
                      pattern={
                        name === 'mainModel' || name === 'evaluatorModel'
                          ? String.raw`\s*[\w.\/:@+\-]+\s*`
                          : name === 'name'
                            ? String.raw`.*\S.*`
                            : undefined
                      }
                      patternHint={
                        name === 'name'
                          ? 'Enter a name with at least one visible character.'
                          : name === 'mainModel' || name === 'evaluatorModel'
                            ? 'Use a model ID such as openai/gpt-4o-mini, without spaces between characters.'
                            : undefined
                      }
                      markdown={!short}
                      compactMarkdown={name === 'personality'}
                      description={fieldGuidance[name]}
                      maxLength={
                        name === 'name'
                          ? 80
                          : name === 'mainModel' || name === 'evaluatorModel'
                            ? 160
                            : name === 'mission'
                              ? 2000
                              : 12000
                      }
                    />
                  );
                })}
              </div>
            )}
            {group.id === 'identity' && identityContent}
            {group.id === 'models' && agentId && (
              <p className="field-hint">
                Manage the API key in{' '}
                <Link
                  className="knowledge-source-link"
                  href={`/agents/${agentId}?tab=access&access=openrouter`}
                  scroll={false}
                >
                  Access → OpenRouter
                </Link>
                .
              </p>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
