'use client';

import { useId, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { type ModelCapability, modelProfileIssues } from '@/lib/runtime/model-capabilities';
import {
  describeReasoning,
  minimumReasoningTokens,
  type ModelChannel,
  type ModelOverride,
  type ModelProfile,
  type ModelProfiles,
  type ModelStage,
  modelStageLabels,
  modelStages,
  resolveBrowserModelProfile,
  type ResolvedModelProfile,
  resolveModelProfile,
  type SamplingField,
  samplingFields,
  samplingKeys,
} from '@/lib/runtime/model-profiles';

export type ModelEditorOptions = {
  models: ModelCapability[];
  channels: ModelChannel[];
  available: boolean;
};

type ModelRow = { stage: ModelStage; channel?: string };

function reasoningValue(value: ModelOverride['reasoning']) {
  if (value === undefined) return 'inherit';
  if (value === null) return 'default';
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
  effective,
  allowInherit,
  inheritedLabel,
  onChange,
}: {
  field: SamplingField;
  value: number | null | undefined;
  effective: number | undefined;
  allowInherit: boolean;
  inheritedLabel: string;
  onChange: (value: number | null | undefined) => void;
}) {
  const { label, min, max } = samplingFields[field];
  const explicit = typeof value === 'number';
  return (
    <div className="model-setting">
      <label>
        <span>{label}</span>
        <select
          data-slot="input"
          className="model-input"
          value={explicit ? 'value' : allowInherit && value === undefined ? 'inherit' : 'default'}
          onChange={(event) => {
            const choice = event.target.value;
            onChange(
              choice === 'value'
                ? (effective ?? parameterDefaults[field])
                : choice === 'default' && allowInherit
                  ? null
                  : undefined,
            );
          }}
        >
          {allowInherit && <option value="inherit">Inherit</option>}
          <option value="default">Provider default</option>
          <option value="value">Set value</option>
        </select>
      </label>
      {explicit && (
        <input
          key={`${label}-value`}
          data-slot="input"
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
      <small className="muted">
        Effective {effective ?? 'Provider default'}
        {allowInherit && value === undefined ? inheritedLabel : ''}
      </small>
    </div>
  );
}

function reasoningChoices(
  capability: ModelCapability['reasoning'],
  effective: ResolvedModelProfile,
  allowInherit: boolean,
) {
  type Reasoning = ModelOverride['reasoning'];
  const choices = new Map<string, { label: string; setting: Reasoning }>();
  if (allowInherit) choices.set('inherit', { label: 'Inherit', setting: undefined });
  choices.set('default', { label: 'Provider default', setting: allowInherit ? null : undefined });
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
  allowInherit,
  inheritedLabel,
  onChange,
}: {
  value: ModelOverride['reasoning'];
  effective: ResolvedModelProfile;
  capability: ModelCapability['reasoning'];
  allowInherit: boolean;
  inheritedLabel: string;
  onChange: (value: ModelOverride['reasoning']) => void;
}) {
  if (!capability && value === undefined && !effective.reasoning) return null;
  const selected = value === undefined && !allowInherit ? 'default' : reasoningValue(value);
  const choices = reasoningChoices(capability, effective, allowInherit);
  return (
    <div className="model-setting">
      <label>
        <span>Reasoning</span>
        <select
          data-slot="input"
          className="model-input"
          value={selected}
          onChange={(event) => onChange(choices.get(event.target.value)?.setting)}
        >
          {!choices.has(selected) && (
            <option value={selected} disabled>
              Saved setting ({selected})
            </option>
          )}
          {[...choices].map(([key, { label }]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {value?.mode === 'budget' && (
        <label>
          <span>Reasoning token budget</span>
          <input
            data-slot="input"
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
      <small className="muted">
        Effective {describeReasoning(effective.reasoning)}
        {selected === 'inherit' ? inheritedLabel : ''}
      </small>
    </div>
  );
}

function ProfileFields({
  draft,
  effective,
  model,
  listId,
  allowInherit,
  inheritedLabel,
  onChange,
}: {
  draft: ModelOverride;
  effective: ResolvedModelProfile;
  model: ModelCapability | undefined;
  listId: string;
  allowInherit: boolean;
  inheritedLabel: string;
  onChange: (draft: ModelOverride) => void;
}) {
  const supported = new Set(model?.sampling);
  const visibleSampling = samplingKeys.filter(
    (key) => supported.has(key) || draft[key] !== undefined || effective[key] !== undefined,
  );
  const advanced = visibleSampling.filter((key) => key !== 'temperature');
  const renderSetting = (key: SamplingField) => (
    <NumberSetting
      key={key}
      field={key}
      value={draft[key]}
      effective={effective[key]}
      allowInherit={allowInherit}
      inheritedLabel={inheritedLabel}
      onChange={(next) => onChange({ ...draft, [key]: next })}
    />
  );
  return (
    <div className="model-profile-fields">
      <label>
        <span>Model ID</span>
        <input
          data-slot="input"
          className="model-input"
          aria-label="Model ID"
          type="text"
          list={listId}
          autoComplete="off"
          value={draft.modelId ?? ''}
          placeholder={allowInherit ? effective.modelId : 'provider/model'}
          required={!allowInherit}
          maxLength={160}
          pattern={String.raw`\s*[\w.\/:@+~\-]+\s*`}
          onChange={(event) => {
            const modelId = event.target.value;
            onChange({
              modelId: allowInherit && modelId === '' ? undefined : modelId,
              maxOutputTokens: draft.maxOutputTokens,
            });
          }}
        />
        {allowInherit && (
          <small className="muted">
            Effective {effective.modelId}
            {draft.modelId === undefined ? ' · Inherited' : ''}
          </small>
        )}
      </label>
      <label>
        <span>Total output cap (tokens)</span>
        <input
          data-slot="input"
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
          Effective {effective.maxOutputTokens.toLocaleString()} tokens
          {draft.maxOutputTokens === undefined
            ? allowInherit
              ? ' · Inherited'
              : ' · Orbit default'
            : ''}
        </small>
      </label>
      <ReasoningSetting
        value={draft.reasoning}
        effective={effective}
        capability={model?.reasoning}
        allowInherit={allowInherit}
        inheritedLabel={inheritedLabel}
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

function profileSummary(row: ModelOverride) {
  return [
    row.modelId,
    row.maxOutputTokens === undefined
      ? undefined
      : `${row.maxOutputTokens.toLocaleString()} tokens`,
    row.reasoning === undefined
      ? undefined
      : `Reasoning ${describeReasoning(row.reasoning ?? undefined)}`,
    ...samplingKeys.flatMap((key) => {
      const value = row[key];
      return value === undefined
        ? []
        : [`${samplingFields[key].label} ${value ?? 'Provider default'}`];
    }),
  ]
    .filter(Boolean)
    .join(' · ');
}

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
  const [adding, setAdding] = useState(false);
  const [channelId, setChannelId] = useState('');
  const [stage, setStage] = useState<ModelStage | ''>('');
  const [newRow, setNewRow] = useState('');
  const addButton = useRef<HTMLButtonElement>(null);
  const issues = modelProfileIssues(
    profiles,
    initial,
    options.channels,
    options.available ? options.models : [],
  );
  const addable = options.channels.filter((channel) =>
    channel.stages.some((item) => !profiles.overrides[channel.id]?.[item]),
  );

  function commit(next: ModelProfiles) {
    setProfiles(next);
    serialized.current?.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function update(row: ModelRow, draft?: ModelOverride) {
    if (!row.channel) {
      if (draft)
        commit({
          ...profiles,
          defaults: { ...profiles.defaults, [row.stage]: draft as ModelProfile },
        });
      return;
    }
    const rows = { ...profiles.overrides[row.channel] };
    if (draft) rows[row.stage] = draft;
    else delete rows[row.stage];
    const overrides = { ...profiles.overrides };
    if (Object.keys(rows).length) overrides[row.channel] = rows;
    else delete overrides[row.channel];
    commit({ ...profiles, overrides });
  }

  function renderRow(row: ModelRow) {
    const { channel, stage: currentStage } = row;
    const key = `${channel ?? 'default'}-${currentStage}`;
    const draft = channel
      ? profiles.overrides[channel]?.[currentStage]
      : profiles.defaults[currentStage];
    if (!draft) return null;
    const effective = resolveModelProfile(profiles, currentStage, channel);
    const capability = options.available
      ? options.models.find(({ id }) => id === effective.modelId.trim())
      : undefined;
    const label = modelStageLabels[currentStage];
    const title = channel
      ? `${options.channels.find(({ id }) => id === channel)?.label ?? channel} · ${label}`
      : label;
    const rowIssues = issues.filter(
      (issue) => issue.channel === channel && issue.stage === currentStage,
    );
    return (
      <details
        key={key}
        className="model-profile-row"
        data-model-row={key}
        open={newRow === key ? true : undefined}
      >
        <summary>
          <strong>{title}</strong>
          <span className="muted">
            {channel ? profileSummary(draft) || 'Inherited' : profileSummary(effective)}
          </span>
          {rowIssues.length > 0 && (
            <span className="model-profile-error" role="status">
              {rowIssues[0].message}
            </span>
          )}
        </summary>
        <ProfileFields
          draft={draft}
          effective={effective}
          model={capability}
          listId={listId}
          allowInherit={Boolean(channel)}
          inheritedLabel={
            effective.modelId === profiles.defaults[currentStage].modelId
              ? ' · Inherited'
              : ' · Model default'
          }
          onChange={(value) => update(row, value)}
        />
        {rowIssues.length > 1 && (
          <ul className="model-profile-error">
            {rowIssues.slice(1).map(({ message }) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        )}
        {channel && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              update(row);
              requestAnimationFrame(() => addButton.current?.focus());
            }}
          >
            Remove override <span className="sr-only">{title}</span>
          </Button>
        )}
      </details>
    );
  }

  function renderBrowserRow() {
    const browser = profiles.defaults.browser;
    const effective = resolveBrowserModelProfile(profiles);
    const capability = options.available
      ? options.models.find(({ id }) => id === effective.modelId.trim())
      : undefined;
    const browserIssue = issues.find((issue) => issue.stage === 'browser');
    return (
      <details className="model-profile-row" data-model-row="default-browser">
        <summary>
          <strong>Browser</strong>
          <span className="muted">
            {browser ? profileSummary(effective) : 'Uses the Main model'}
          </span>
          {browserIssue && (
            <span className="model-profile-error" role="status">
              {browserIssue.message}
            </span>
          )}
        </summary>
        <p className="field-hint">
          Drives the agent’s own browser for browser.task and browser.submit. It needs tool calling.
        </p>
        {browser ? (
          <>
            <ProfileFields
              draft={browser}
              effective={effective}
              model={capability}
              listId={listId}
              allowInherit={false}
              inheritedLabel=""
              onChange={(value) =>
                commit({
                  ...profiles,
                  defaults: { ...profiles.defaults, browser: value as ModelProfile },
                })
              }
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                const { browser: _removed, ...defaults } = profiles.defaults;
                commit({ ...profiles, defaults });
              }}
            >
              Use the Main model
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              commit({
                ...profiles,
                defaults: { ...profiles.defaults, browser: { ...profiles.defaults.main } },
              })
            }
          >
            Choose a browser model
          </Button>
        )}
      </details>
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
      {modelStages.map((item) => renderRow({ stage: item }))}
      {renderBrowserRow()}
      <div className="model-override-heading">
        <h3>Overrides</h3>
        {addable.length > 0 && (
          <Button
            ref={addButton}
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={adding}
            onClick={() => setAdding(!adding)}
          >
            Add override
          </Button>
        )}
      </div>
      {adding && addable.length > 0 && (
        <div className="model-add-controls">
          <label>
            <span>Channel</span>
            <select
              data-slot="input"
              className="model-input"
              aria-label="Channel"
              value={channelId}
              onChange={(event) => {
                setChannelId(event.target.value);
                setStage('');
              }}
            >
              <option value="">Choose channel</option>
              {addable.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {channelId && (
            <label>
              <span>Stage</span>
              <select
                data-slot="input"
                className="model-input"
                aria-label="Stage"
                value={stage}
                onChange={(event) => {
                  const selected = modelStages.find((item) => item === event.target.value);
                  setStage(selected ?? '');
                }}
              >
                <option value="">Choose stage</option>
                {addable
                  .find(({ id }) => id === channelId)
                  ?.stages.filter((item) => !profiles.overrides[channelId]?.[item])
                  .map((item) => (
                    <option key={item} value={item}>
                      {modelStageLabels[item]}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <Button
            type="button"
            size="sm"
            disabled={!channelId || !stage}
            onClick={() => {
              if (!channelId || !stage) return;
              update({ channel: channelId, stage }, {});
              setNewRow(`${channelId}-${stage}`);
              setAdding(false);
              setChannelId('');
              setStage('');
              requestAnimationFrame(() =>
                serialized.current?.parentElement
                  ?.querySelector<HTMLElement>(`[data-model-row="${channelId}-${stage}"] > summary`)
                  ?.focus(),
              );
            }}
          >
            Add
          </Button>
        </div>
      )}
      {Object.entries(profiles.overrides).flatMap(([channel, rows]) =>
        modelStages.filter((item) => rows[item]).map((item) => renderRow({ channel, stage: item })),
      )}
    </div>
  );
}
