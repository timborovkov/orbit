import { expect, test } from 'bun:test';

import { publicationRates } from '@/lib/runtime/routines/metrics';

test('publishing rates distinguish missing metrics, zero views, and zero engagement', () => {
  expect(publicationRates({ impressions: 200, likes: 10, reposts: 2, replies: 4 })).toEqual({
    replyRate: 0.02,
    engagementRate: 0.08,
  });
  expect(publicationRates({ impressions: 200, likes: null, reposts: 0, replies: 0 })).toEqual({
    replyRate: 0,
    engagementRate: null,
  });
  expect(publicationRates({ impressions: 0, likes: 0, reposts: 0, replies: 0 })).toEqual({
    replyRate: null,
    engagementRate: null,
  });
});
