'use client';

import { type ReactNode, useId, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { Input } from '@/components/ui/input';
import { type ModelCapability, modelProfileIssues } from '@/lib/runtime/model-capabilities';
import {
  describeReasoning,
  minimumReasoningTokens,
  type ModelProfile,
  type ModelProfiles,
  type ModelStage,
  modelStageLabels,
  type ResolvedModelProfile,
  resolveModelProfile,
  type SamplingField,
  samplingFields,
  samplingKeys,
} from '@/lib/runtime/model-profiles';

export type ModelEditorOptions = {
  models: ModelCapability[];
  available: boolean;
};

type Stage = ModelStage | 'browser';

function reasoningValue(value: ModelProfile['reasoning']) {
  if (!value) return 'default';
  if (value.mode === 'budget') return 'budget';
  if (value.mode === 'toggle') return value.enabled ? 'on' : 'off';
  return value.effort;
}

const parameterDefaults = {
  temperature: 1,
  topP: 1,
  topK: 0,
  frequencyPenalty: 0,
  presencePenalty: 0,
};

function NumberSetting({
  field,
  value,
  onChange,
}: {
  field: SamplingField;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
}) {
  const { label, min, max } = samplingFields[field];
  return (
    <div className="model-setting">
      <label>
        <span>{label}</span>
        <ChoiceSelect
          className="model-input"
          value={value === undefined ? 'default' : 'value'}
          onValueChange={(choice) =>
            onChange(choice === 'value' ? parameterDefaults[field] : undefined)
          }
          options={[
            { value: 'default', label: 'Provider default' },
            { value: 'value', label: 'Set value' },
          ]}
        />
      </label>
      {value !== undefined && (
        <Input
          key={`${label}-value`}
          className="model-input"
          aria-label={`${label} value`}
          type="number"
          min={min}
          max={max}
          step={field === 'topK' ? 1 : 'any'}
          required
          defaultValue={value}
          onChange={(event) => {
            if (Number.isFinite(event.target.valueAsNumber)) onChange(event.target.valueAsNumber);
          }}
        />
      )}
    </div>
  );
}

function reasoningChoices(
  capability: ModelCapability['reasoning'],
  effective: ResolvedModelProfile,
) {
  type Reasoning = ModelProfile['reasoning'];
  const choices = new Map<string, { label: string; setting: Reasoning }>();
  choices.set('default', { label: 'Provider default', setting: undefined });
  if (!capability) return choices;
  for (const effort of capability.efforts) {
    choices.set(effort, { label: effort, setting: { mode: 'effort', effort } });
  }
  if (capability.budget) {
    choices.set('budget', {
      label: 'Token budget',
      setting: {
        mode: 'budget',
        tokens: Math.max(
          minimumReasoningTokens(effective.modelId),
          Math.floor(effective.maxOutputTokens / 2),
        ),
      },
    });
  }
  if (!capability.mandatory) {
    if (!capability.efforts.length)
      choices.set('on', { label: 'On', setting: { mode: 'toggle', enabled: true } });
    choices.set('off', { label: 'Off', setting: { mode: 'toggle', enabled: false } });
  }
  return choices;
}

function ReasoningSetting({
  value,
  effective,
  capability,
  onChange,
}: {
  value: ModelProfile['reasoning'];
  effective: ResolvedModelProfile;
  capability: ModelCapability['reasoning'];
  onChange: (value: ModelProfile['reasoning']) => void;
}) {
  if (!capability && !value) return null;
  const selected = reasoningValue(value);
  const choices = reasoningChoices(capability, effective);
  return (
    <div className="model-setting">
      <label>
        <span>Reasoning</span>
        <ChoiceSelect
          className="model-input"
          value={selected}
          onValueChange={(key) => onChange(choices.get(key)?.setting)}
          options={[
            ...(choices.has(selected)
              ? []
              : [{ value: selected, label: `Saved setting (${selected})`, disabled: true }]),
            ...[...choices].map(([key, { label }]) => ({ value: key, label })),
          ]}
        />
      </label>
      {value?.mode === 'budget' && (
        <label>
          <span>Reasoning token budget</span>
          <Input
            className="model-input"
            type="number"
            required
            min={minimumReasoningTokens(effective.modelId)}
            max={effective.maxOutputTokens - 1}
            defaultValue={value.tokens}
            onChange={(event) => {
              const tokens = event.target.valueAsNumber;
              if (Number.isFinite(tokens)) onChange({ mode: 'budget', tokens });
            }}
          />
        </label>
      )}
    </div>
  );
}

function ProfileFields({
  draft,
  effective,
  model,
  listId,
  onChange,
}: {
  draft: ModelProfile;
  effective: ResolvedModelProfile;
  model: ModelCapability | undefined;
  listId: string;
  onChange: (draft: ModelProfile) => void;
}) {
  const supported = new Set(model?.sampling);
  const visibleSampling = samplingKeys.filter(
    (key) => supported.has(key) || draft[key] !== undefined,
  );
  const advanced = visibleSampling.filter((key) => key !== 'temperature');
  const renderSetting = (key: SamplingField) => (
    <NumberSetting
      key={key}
      field={key}
      value={draft[key]}
      onChange={(next) => onChange({ ...draft, [key]: next })}
    />
  );
  return (
    <div className="model-profile-fields">
      <label>
        <span>Model ID</span>
        <Input
          className="model-input"
          aria-label="Model ID"
          type="text"
          list={listId}
          autoComplete="off"
          value={draft.modelId}
          placeholder="provider/model"
          required
          maxLength={160}
          pattern={String.raw`\s*[\w.\/:@+~\-]+\s*`}
          onChange={(event) =>
            onChange({ modelId: event.target.value, maxOutputTokens: draft.maxOutputTokens })
          }
        />
      </label>
      <label>
        <span>Total output cap (tokens)</span>
        <Input
          className="model-input"
          type="number"
          min={1}
          placeholder={String(effective.maxOutputTokens)}
          value={draft.maxOutputTokens ?? ''}
          onChange={(event) => {
            onChange({
              ...draft,
              maxOutputTokens: event.target.value === '' ? undefined : event.target.valueAsNumber,
            });
          }}
        />
        <small className="muted">
          {effective.maxOutputTokens.toLocaleString()} tokens
          {draft.maxOutputTokens === undefined ? ' · Orbit default' : ''}
        </small>
      </label>
      <ReasoningSetting
        value={draft.reasoning}
        effective={effective}
        capability={model?.reasoning}
        onChange={(reasoning) => onChange({ ...draft, reasoning })}
      />
      {visibleSampling.includes('temperature') && renderSetting('temperature')}
      {advanced.length > 0 && (
        <details className="model-sampling">
          <summary>Advanced sampling</summary>
          {advanced.map(renderSetting)}
        </details>
      )}
    </div>
  );
}

function profileSummary(profile: ResolvedModelProfile) {
  return [
    profile.modelId,
    `${profile.maxOutputTokens.toLocaleString()} tokens`,
    ...(profile.reasoning ? [`Reasoning ${describeReasoning(profile.reasoning)}`] : []),
    ...samplingKeys.flatMap((key) =>
      profile[key] === undefined ? [] : [`${samplingFields[key].label} ${profile[key]}`],
    ),
  ].join(' · ');
}

const rows: { stage: Stage; title: string; hint: string }[] = [
  { stage: 'main', title: modelStageLabels.main, hint: 'Does the agent’s own work.' },
  {
    stage: 'reading',
    title: modelStageLabels.reading,
    hint: 'Reads and researches when the agent delegates a task. It reports back and cannot act. A cheaper model fits here.',
  },
  {
    stage: 'browser',
    title: 'Browser',
    hint: 'Drives the agent’s own browser. Pick a model that supports tool calling.',
  },
];

export function ModelProfilesEditor({
  initial,
  options,
}: {
  initial: ModelProfiles;
  options: ModelEditorOptions;
}) {
  const listId = useId();
  const serialized = useRef<HTMLInputElement>(null);
  const [profiles, setProfiles] = useState(initial);
  const catalog = options.available ? options.models : [];
  const issues = modelProfileIssues(profiles, initial, catalog);

  function commit(defaults: ModelProfiles['defaults']) {
    setProfiles({ defaults });
    serialized.current?.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function browserChoice(browser: ModelProfile | undefined): ReactNode {
    const { browser: _removed, ...defaults } = profiles.defaults;
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() =>
          commit(browser ? defaults : { ...defaults, browser: { ...profiles.defaults.main } })
        }
      >
        {browser ? 'Use the Main model' : 'Choose a browser model'}
      </Button>
    );
  }

  return (
    <div className="model-editor">
      <input type="hidden" name="models" value={JSON.stringify(profiles)} ref={serialized} />
      <datalist id={listId}>
        {options.models.map(({ id, name }) => (
          <option key={id} value={id} label={name} />
        ))}
      </datalist>
      {!options.available && (
        <p className="field-hint">
          The OpenRouter catalog is temporarily unavailable. Saved settings are still available.
        </p>
      )}
      {rows.map(({ stage, title, hint }) => {
        const draft = profiles.defaults[stage];
        const effective = resolveModelProfile(profiles, stage);
        const [first, ...others] = issues.filter((issue) => issue.stage === stage);
        return (
          <details key={stage} className="model-profile-row" data-model-row={`default-${stage}`}>
            <summary>
              <strong>{title}</strong>
              <span className="muted">
                {draft ? profileSummary(effective) : 'Uses the Main model'}
              </span>
              {first && (
                <span className="model-profile-error" role="status">
                  {first.message}
                </span>
              )}
            </summary>
            <p className="field-hint">{hint}</p>
            {draft && (
              <ProfileFields
                draft={draft}
                effective={effective}
                model={catalog.find(({ id }) => id === effective.modelId.trim())}
                listId={listId}
                onChange={(value) => commit({ ...profiles.defaults, [stage]: value })}
              />
            )}
            {others.length > 0 && (
              <ul className="model-profile-error">
                {others.map(({ message }) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            )}
            {stage === 'browser' && browserChoice(draft)}
          </details>
        );
      })}
    </div>
  );
}
