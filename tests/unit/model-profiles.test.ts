import { expect, test } from 'bun:test';

import { channelModelOptions, registerChannel } from '@/lib/runtime/channels/registry';
import { modelProfileIssues, parseModelCatalog } from '@/lib/runtime/model-capabilities';
import {
  type ModelProfiles,
  modelProfiles,
  reasoningEfforts,
  resolveModelProfile,
} from '@/lib/runtime/model-profiles';

const defaults = {
  evaluator: { modelId: 'example/cheap', reasoning: { mode: 'effort', effort: 'high' } as const },
  main: { modelId: 'example/main', temperature: 0 },
};

test('legacy IDs keep the default cap and omit provider parameters', () => {
  const profiles = modelProfiles({ evaluatorModel: 'example/cheap', mainModel: 'example/main' });
  expect(resolveModelProfile(profiles, 'main')).toEqual({
    modelId: 'example/main',
    maxOutputTokens: 3000,
  });
});

test('an override keeps following its default model and can omit an inherited parameter', () => {
  const profiles = {
    defaults,
    overrides: { email: { main: { maxOutputTokens: 8000 }, evaluator: { reasoning: null } } },
  };
  expect(resolveModelProfile(profiles, 'evaluator', 'email').reasoning).toBeUndefined();
  expect(resolveModelProfile(profiles, 'evaluator', 'reddit').reasoning).toEqual(
    defaults.evaluator.reasoning,
  );
  expect(resolveModelProfile(profiles, 'main', 'email')).toEqual({
    modelId: 'example/main',
    maxOutputTokens: 8000,
    temperature: 0,
  });
  const updated = { ...profiles, defaults: { ...defaults, main: { modelId: 'example/new' } } };
  expect(resolveModelProfile(updated, 'main', 'email')).toEqual({
    modelId: 'example/new',
    maxOutputTokens: 8000,
  });
});

test('a different model inherits only the output cap and uses its own explicit parameters', () => {
  const profiles = {
    defaults: { ...defaults, main: { ...defaults.main, maxOutputTokens: 8000 } },
    overrides: { email: { main: { modelId: 'example/new', topP: 0.5 } } },
  };
  expect(resolveModelProfile(profiles, 'main', 'email')).toEqual({
    modelId: 'example/new',
    maxOutputTokens: 8000,
    topP: 0.5,
  });
});

test('catalog metadata distinguishes omitted efforts, unrestricted efforts and mandatory reasoning', () => {
  const catalog = parseModelCatalog({
    data: [
      { id: 'example/none', name: 'None' },
      { id: 'example/toggle', name: 'Toggle', reasoning: {} },
      { id: 'example/budget', name: 'Budget', reasoning: { supports_max_tokens: true } },
      { id: 'example/effort', name: 'Effort', reasoning: { supported_efforts: ['low'] } },
      { id: 'example/all', name: 'All', reasoning: { supported_efforts: null, mandatory: true } },
    ],
  });
  expect(catalog.map((model) => model.reasoning?.efforts)).toEqual([
    undefined,
    [],
    [],
    ['low'],
    [...reasoningEfforts],
  ]);
  expect(catalog[2]?.reasoning?.budget).toBe(true);
  const saved = {
    defaults: { evaluator: { modelId: 'example/none' }, main: { modelId: 'example/all' } },
    overrides: {},
  };
  const edited: ModelProfiles = {
    defaults: {
      ...saved.defaults,
      main: { ...saved.defaults.main, reasoning: { mode: 'toggle', enabled: false } },
    },
    overrides: {},
  };
  expect(modelProfileIssues(edited, saved, [], catalog)).toMatchObject([{ stage: 'main' }]);
});

test('outages allow unrelated changes but flag new parameters and rows made invalid by a default', () => {
  const saved: ModelProfiles = {
    defaults: { ...defaults, main: { ...defaults.main, maxOutputTokens: 8000 } },
    overrides: { email: { main: { reasoning: { mode: 'budget', tokens: 4000 } } } },
  };
  const channels = [{ id: 'email', label: 'Email', stages: ['evaluator', 'main'] as const }];
  expect(modelProfileIssues(saved, saved, channels, [])).toEqual([]);
  const edited: ModelProfiles = {
    ...saved,
    defaults: { ...saved.defaults, main: { ...saved.defaults.main, maxOutputTokens: 3000 } },
  };
  expect(modelProfileIssues(edited, saved, channels, [])).toMatchObject([
    {
      stage: 'main',
      channel: 'email',
      message: 'The reasoning budget must be lower than the output cap.',
    },
  ]);
  expect(
    modelProfileIssues(
      {
        ...saved,
        overrides: {
          ...saved.overrides,
          email: { ...saved.overrides.email, evaluator: { temperature: 0 } },
        },
      },
      saved,
      channels,
      [],
    ),
  ).toMatchObject([{ channel: 'email', stage: 'evaluator' }]);
});

test('a new channel contributes eligible stages without adding configuration rows', () => {
  const remove = registerChannel({
    id: 'reddit-fixture',
    label: 'Reddit fixture',
    run: { mode: 'evaluate', stages: ['evaluator', 'main'] },
  });
  try {
    const profiles: ModelProfiles = { defaults, overrides: {} };
    expect(channelModelOptions().find(({ id }) => id === 'reddit-fixture')?.stages).toEqual([
      'evaluator',
      'main',
    ]);
    expect(resolveModelProfile(profiles, 'main', 'reddit-fixture')).toEqual(
      resolveModelProfile(profiles, 'main'),
    );
    expect(profiles.overrides).toEqual({});
    expect(channelModelOptions().find(({ id }) => id === 'x_dm')?.stages).toEqual(['main']);
  } finally {
    remove();
  }
});

test('a changed browser model must be listed with tool calling', () => {
  const catalog = parseModelCatalog({
    data: [
      { id: 'example/main', name: 'Main', supported_parameters: ['tools'] },
      { id: 'example/plain', name: 'Plain', supported_parameters: ['temperature'] },
    ],
  });
  expect(catalog.map(({ tools }) => tools)).toEqual([true, false]);
  const saved: ModelProfiles = { defaults, overrides: {} };
  const withBrowser = (modelId: string): ModelProfiles => ({
    defaults: { ...defaults, browser: { modelId } },
    overrides: {},
  });
  expect(modelProfileIssues(withBrowser('example/main'), saved, [], catalog)).toEqual([]);
  expect(modelProfileIssues(withBrowser('example/plain'), saved, [], catalog)).toEqual([
    { stage: 'browser', message: 'The browser model must support tool calling.' },
  ]);
  expect(modelProfileIssues(withBrowser('example/missing'), saved, [], catalog)).toMatchObject([
    { stage: 'browser' },
  ]);
  expect(modelProfileIssues(withBrowser('example/plain'), saved, [], [])).toEqual([]);
});
