import { expect, test } from 'bun:test';

import { reviewableChatConfig } from '@/lib/runtime/chat-config-proposal';
import { configSchema } from '@/lib/runtime/config';
import { simulationDecisionSchema } from '@/lib/runtime/simulation';

const base = configSchema.parse({
  name: 'Maya',
  role: 'Connector',
  mission: 'Make introductions',
  instructions: 'Ask first.',
  personality: 'Warm',
  engagementCriteria: 'Mutual interest',
  mainModel: 'a/b',
  evaluatorModel: 'a/c',
  xSearchQuery: 'founder',
});

test('review shows canonical replacement values and preserves every unrelated stored field', () => {
  const legacy = { ...base, instructions: ' Ask first. ', extra: 'preserve' };
  const review = reviewableChatConfig(legacy, [
    { field: 'instructions', value: ' Ask both people first. ' },
    { field: 'role', value: 'Connector' },
  ]);
  expect(review?.diff).toEqual([
    {
      field: 'instructions',
      label: 'Operating instructions',
      before: ' Ask first. ',
      after: 'Ask both people first.',
    },
  ]);
  expect(review?.config).toEqual({ ...legacy, instructions: 'Ask both people first.' });
  expect(reviewableChatConfig(legacy, [])).toBeNull();
  expect(reviewableChatConfig(legacy, [{ field: 'role', value: 'Connector' }])).toBeNull();
});

test('legacy search queries can be cleared and the review matches the effective saved list', () => {
  const review = reviewableChatConfig(base, [{ field: 'xSearchQuerySettings', value: [] }]);
  expect(JSON.parse(review!.diff[0].before)).toEqual([{ query: 'founder', postType: 'both' }]);
  expect(review!.diff[0].after).toBe('[]');
  expect(review!.config).toMatchObject({
    xSearchQuery: '',
    xSearchQueries: [],
    xSearchQuerySettings: [],
  });
});

test('model proposals validate complete allowed edits and are exclusive to admin chat', () => {
  const decision = {
    answer: 'Try this.',
    citations: [],
    relevant: true,
    priority: 1,
    reason: 'Tune it.',
    actions: [],
  };
  const changes = [{ field: 'mission', value: 'Help support.' }];
  const schema = simulationDecisionSchema({ adminChat: true });
  expect(schema.parse({ ...decision, configChanges: changes })).toHaveProperty(
    'configChanges',
    changes,
  );
  expect(schema.parse(decision)).toHaveProperty('configChanges', []);
  expect(
    simulationDecisionSchema({ grounded: true }).parse({ ...decision, configChanges: changes }),
  ).not.toHaveProperty('configChanges');
  for (const invalid of [
    [{ field: 'enabledTools', value: ['x.post'] }],
    [{ field: 'name', value: ' ' }],
    [...changes, ...changes],
    [{ field: 'xDiscoveryMaxPostsPerPoll', value: 51 }],
    [{ field: 'instructions', value: 'test', approval: 'applied' }],
  ]) {
    expect(schema.safeParse({ ...decision, configChanges: invalid }).success).toBe(false);
    expect(reviewableChatConfig(base, invalid)).toBeNull();
  }
});

test('changes a proposed default model while preserving caps and sparse overrides', () => {
  const withProfiles = {
    ...base,
    models: {
      ...base.models,
      defaults: {
        ...base.models.defaults,
        main: { modelId: 'a/b', maxOutputTokens: 6000, temperature: 0 },
      },
      overrides: { email: { main: { maxOutputTokens: 8000 } } },
    },
  };
  const proposal = reviewableChatConfig(withProfiles, [{ field: 'mainModel', value: 'a/d' }]);
  expect(proposal?.config).toMatchObject({
    models: {
      defaults: { main: { modelId: 'a/d', maxOutputTokens: 6000 }, evaluator: { modelId: 'a/c' } },
      overrides: withProfiles.models.overrides,
    },
  });
  expect(proposal?.config).not.toHaveProperty('models.defaults.main.temperature');
  expect(proposal?.diff[0].before).toContain('"temperature": 0');
  expect(proposal?.diff[0].after).not.toContain('temperature');
});
