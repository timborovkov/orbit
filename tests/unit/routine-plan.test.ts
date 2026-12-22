import { expect, test } from 'bun:test';

import {
  everyMinutes,
  followingPost,
  laterPosts,
  postingRhythm,
  rhythmText,
  waitText,
} from '@/lib/routine-plan';
import type { EditorialPolicy } from '@/lib/runtime/x/editorial-policy';

const policy: EditorialPolicy = {
  formats: [],
  providerTrends: false,
  timezone: 'UTC',
  topics: '',
  formatMix: '',
  weeklyMinimum: 3,
  weeklyMaximum: 5,
  spacingHours: 6,
  dailyLimit: 1,
  quiet: { start: '20:00', end: '08:00' },
};
const monday = new Date('2026-06-01T10:00:00Z');
const nextMonday = new Date('2026-06-08T10:00:00Z');

test('intervals and waits read as words', () => {
  expect([1, 15, 60, 120, 1440, 90].map(everyMinutes)).toEqual([
    'Every minute',
    'Every 15 minutes',
    'Every hour',
    'Every 2 hours',
    'Every day',
    'Every 90 minutes',
  ]);
  expect([0, 30, 60, 300, 3600].map(waitText)).toEqual([
    'Right away',
    'After 30 seconds',
    'After 1 minute',
    'After 5 minutes',
    'After 1 hour',
  ]);
});

test('a fixed interval wins over the weekly plan', () => {
  expect(postingRhythm(24, policy)).toBe('interval');
  expect(rhythmText(24, policy)).toBe('Every day');
  expect(postingRhythm(null, policy)).toBe('weekly');
  expect(rhythmText(null, policy)).toBe('3 to 5 a week');
  expect(postingRhythm(null)).toBe('none');
});

test('later posts follow the interval up to the end of the view', () => {
  const later = laterPosts(monday, { intervalHours: 48 }, nextMonday);
  expect(later.map((at) => at.toISOString().slice(0, 10))).toEqual([
    '2026-06-03',
    '2026-06-05',
    '2026-06-07',
  ]);
  expect(laterPosts(monday, { intervalHours: null }, nextMonday)).toEqual([]);
});

test('later posts of a weekly plan stay out of the quiet hours', () => {
  const settings = { intervalHours: null, editorialPolicy: policy };
  const later = laterPosts(monday, settings, nextMonday);
  expect(later.length).toBeGreaterThanOrEqual(2);
  expect(later.length).toBeLessThanOrEqual(5);
  for (const at of later) {
    expect(at.getUTCHours()).toBeGreaterThanOrEqual(8);
    expect(at.getUTCHours()).toBeLessThan(20);
  }
  expect(followingPost(monday, settings)).toEqual(later[0]);
});
