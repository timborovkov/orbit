'use client';

import { useId, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { Input } from '@/components/ui/input';
import { type ModelCapability, modelProfileIssues } from '@/lib/runtime/model-capabilities';
import {
  minimumReasoningTokens,
  type ModelProfile,
  type ModelProfiles,
  type ModelStage,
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
  part = 'all',
  onChange,
}: {
  draft: ModelProfile;
  effective: ResolvedModelProfile;
  model: ModelCapability | undefined;
  listId: string;
  /** The model on its own, how it is used, or both. */
  part?: 'model' | 'details' | 'all';
  onChange: (draft: ModelProfile) => void;
}) {
  const supported = new Set(model?.sampling);
  const visibleSampling = samplingKeys.filter(
    (key) => supported.has(key) || draft[key] !== undefined,
  );
  const modelField = (
    <label>
      <span>Model</span>
      <Input
        className="model-input"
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
  );
  if (part === 'model') return <div className="model-profile-fields">{modelField}</div>;
  return (
    <div className="model-profile-fields">
      {part === 'all' && modelField}
      <label>
        <span>Longest answer, in tokens</span>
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
      </label>
      <ReasoningSetting
        value={draft.reasoning}
        effective={effective}
        capability={model?.reasoning}
        onChange={(reasoning) => onChange({ ...draft, reasoning })}
      />
      {visibleSampling.map((key) => (
        <NumberSetting
          key={key}
          field={key}
          value={draft[key]}
          onChange={(next) => onChange({ ...draft, [key]: next })}
        />
      ))}
    </div>
  );
}

const rows: { stage: Stage; title: string; hint: string }[] = [
  { stage: 'main', title: 'Its own work', hint: 'How the model above is used.' },
  {
    stage: 'reading',
    title: 'Reading and research',
    hint: 'Reads long material for it and reports back. A cheaper model fits here.',
  },
  {
    stage: 'browser',
    title: 'Browser',
    hint: 'Works in its own browser. Needs a model that can use tools.',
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

  const fields = (stage: Stage, part: 'model' | 'details' | 'all') => {
    const draft = profiles.defaults[stage];
    if (!draft) return null;
    const effective = resolveModelProfile(profiles, stage);
    return (
      <ProfileFields
        part={part}
        draft={draft}
        effective={effective}
        model={catalog.find(({ id }) => id === effective.modelId.trim())}
        listId={listId}
        onChange={(value) => commit({ ...profiles.defaults, [stage]: value })}
      />
    );
  };
  const problems = (stage: Stage) =>
    issues
      .filter((issue) => issue.stage === stage)
      .map(({ message }) => (
        <p key={message} className="model-profile-error" role="status">
          {message}
        </p>
      ));
  const { browser, ...withoutBrowser } = profiles.defaults;

  return (
    <div className="model-editor">
      <input type="hidden" name="models" value={JSON.stringify(profiles)} ref={serialized} />
      <datalist id={listId}>
        {options.models.map(({ id, name }) => (
          <option key={id} value={id} label={name} />
        ))}
      </datalist>
      {fields('main', 'model')}
      {problems('main')}
      {!options.available && (
        <p className="field-hint">
          The list of models could not be loaded. What was saved still works.
        </p>
      )}
      <details className="form-disclosure">
        <summary>More options</summary>
        <div className="form-disclosure-body">
          {rows.map(({ stage, title, hint }) => (
            <section key={stage} className="model-use" data-model-row={stage}>
              <h3>{title}</h3>
              <p className="field-hint">{hint}</p>
              {fields(stage, stage === 'main' ? 'details' : 'all')}
              {stage !== 'main' && problems(stage)}
              {stage === 'browser' && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    commit(
                      browser
                        ? withoutBrowser
                        : { ...withoutBrowser, browser: { ...withoutBrowser.main } },
                    );
                  }}
                >
                  {browser ? 'Use the same model as its own work' : 'Choose another model'}
                </Button>
              )}
            </section>
          ))}
        </div>
      </details>
    </div>
  );
}
