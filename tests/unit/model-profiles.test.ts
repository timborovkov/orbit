import { expect, test } from 'bun:test';

import { modelProfileIssues, parseModelCatalog } from '@/lib/runtime/model-capabilities';
import {
  type ModelProfiles,
  modelProfilesSchema,
  reasoningEfforts,
  resolveModelProfile,
} from '@/lib/runtime/model-profiles';

const defaults = {
  reading: { modelId: 'example/cheap', reasoning: { mode: 'effort', effort: 'high' } as const },
  main: { modelId: 'example/main', temperature: 0 },
};

test('each kind of work uses its own model, and the browser the main one unless it has its own', () => {
  expect(resolveModelProfile({ defaults }, 'main')).toEqual({
    modelId: 'example/main',
    temperature: 0,
    maxOutputTokens: 3000,
  });
  expect(resolveModelProfile({ defaults }, 'reading')).toMatchObject(defaults.reading);
  expect(resolveModelProfile({ defaults }, 'browser').modelId).toBe('example/main');
  const browser = { modelId: 'example/browser', maxOutputTokens: 500 };
  expect(resolveModelProfile({ defaults: { ...defaults, browser } }, 'browser')).toEqual(browser);
});

test('the settings of earlier versions are not accepted any more', () => {
  expect(modelProfilesSchema.safeParse({ defaults }).success).toBe(true);
  expect(modelProfilesSchema.safeParse({ defaults, overrides: {} }).success).toBe(false);
  expect(
    modelProfilesSchema.safeParse({ defaults: { ...defaults, evaluator: defaults.reading } })
      .success,
  ).toBe(false);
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
    defaults: { reading: { modelId: 'example/none' }, main: { modelId: 'example/all' } },
  };
  const edited: ModelProfiles = {
    defaults: {
      ...saved.defaults,
      main: { ...saved.defaults.main, reasoning: { mode: 'toggle', enabled: false } },
    },
  };
  expect(modelProfileIssues(edited, saved, catalog)).toMatchObject([{ stage: 'main' }]);
});

test('during an outage unrelated changes save, and new parameters are flagged', () => {
  const saved: ModelProfiles = {
    defaults: {
      ...defaults,
      main: {
        ...defaults.main,
        maxOutputTokens: 8000,
        reasoning: { mode: 'budget', tokens: 4000 },
      },
    },
  };
  expect(modelProfileIssues(saved, saved, [])).toEqual([]);
  const edited = (stage: 'main' | 'reading', values: object): ModelProfiles => ({
    defaults: { ...saved.defaults, [stage]: { ...saved.defaults[stage], ...values } },
  });
  expect(modelProfileIssues(edited('main', { maxOutputTokens: 3000 }), saved, [])).toEqual([
    { stage: 'main', message: 'The reasoning budget must be lower than the output cap.' },
  ]);
  expect(modelProfileIssues(edited('reading', { temperature: 0 }), saved, [])).toMatchObject([
    { stage: 'reading' },
  ]);
});

test('a changed browser model must be listed with tool calling', () => {
  const catalog = parseModelCatalog({
    data: [
      { id: 'example/main', name: 'Main', supported_parameters: ['tools'] },
      { id: 'example/plain', name: 'Plain', supported_parameters: ['temperature'] },
    ],
  });
  expect(catalog.map(({ tools }) => tools)).toEqual([true, false]);
  const saved: ModelProfiles = { defaults };
  const withBrowser = (modelId: string): ModelProfiles => ({
    defaults: { ...defaults, browser: { modelId } },
  });
  expect(modelProfileIssues(withBrowser('example/main'), saved, catalog)).toEqual([]);
  expect(modelProfileIssues(withBrowser('example/plain'), saved, catalog)).toEqual([
    { stage: 'browser', message: 'The browser model must support tool calling.' },
  ]);
  expect(modelProfileIssues(withBrowser('example/missing'), saved, catalog)).toMatchObject([
    { stage: 'browser' },
  ]);
  expect(modelProfileIssues(withBrowser('example/plain'), saved, [])).toEqual([]);
});
