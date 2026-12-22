import { expect, test } from 'bun:test';

import { chatConfigChanges, reviewableChatConfig } from '@/lib/runtime/chat-config-proposal';
import { configSchema } from '@/lib/runtime/config';

const base = configSchema.parse({
  name: 'Maya',
  role: 'Connector',
  mission: 'Make introductions',
  instructions: 'Ask first.',
  personality: 'Warm',
  engagementCriteria: 'Mutual interest',
  models: { defaults: { main: { modelId: 'a/b' }, reading: { modelId: 'a/c' } } },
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
      label: 'Instructions',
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

test('a suggestion may change only listed settings, each once and completely', () => {
  const changes = [{ field: 'mission', value: 'Help support.' }];
  expect(chatConfigChanges.safeParse(changes).success).toBe(true);
  for (const invalid of [
    [{ field: 'enabledTools', value: ['x.post'] }],
    [{ field: 'name', value: ' ' }],
    [...changes, ...changes],
    [{ field: 'xDiscoveryMaxPostsPerPoll', value: 51 }],
    [{ field: 'instructions', value: 'test', approval: 'applied' }],
  ]) {
    expect(chatConfigChanges.safeParse(invalid).success).toBe(false);
    expect(reviewableChatConfig(base, invalid)).toBeNull();
  }
});

test('changes a proposed model while preserving its cap and the other models', () => {
  const withProfiles = {
    ...base,
    models: {
      ...base.models,
      defaults: {
        ...base.models.defaults,
        main: { modelId: 'a/b', maxOutputTokens: 6000, temperature: 0 },
      },
    },
  };
  const proposal = reviewableChatConfig(withProfiles, [{ field: 'mainModel', value: 'a/d' }]);
  expect(proposal?.config).toMatchObject({
    models: {
      defaults: { main: { modelId: 'a/d', maxOutputTokens: 6000 }, reading: { modelId: 'a/c' } },
    },
  });
  expect(proposal?.config).not.toHaveProperty('models.defaults.main.temperature');
  expect(proposal?.diff[0].before).toContain('"temperature": 0');
  expect(proposal?.diff[0].after).not.toContain('temperature');
});

test('the reading model can be suggested as well', () => {
  const proposal = reviewableChatConfig(base, [{ field: 'readingModel', value: 'a/e' }]);
  expect(proposal?.diff[0].label).toBe('Delegated reading model');
  expect(proposal?.config.models.defaults).toMatchObject({
    main: { modelId: 'a/b' },
    reading: { modelId: 'a/e' },
  });
});
