import { expect, test } from 'bun:test';

import { rhythmText, waitText } from '@/lib/routine-plan';

const monday = new Date('2026-06-01T10:00:00Z');

test('waits read as words', () => {
  expect([0, 30, 60, 300, 3600].map(waitText)).toEqual([
    'Right away',
    'After 30 seconds',
    'After 1 minute',
    'After 5 minutes',
    'After 1 hour',
  ]);
});

test('how often it posts names the weekly aim and the daily limit', () => {
  const limits = { responseDelaySeconds: 60 };
  expect(rhythmText(limits)).toBe('When it has something to say');
  expect(rhythmText(limits, {})).toBe('When it has something to say');
  expect(rhythmText(limits, { weeklyMinimum: 3, weeklyMaximum: 5 })).toBe('3 to 5 a week');
  expect(rhythmText(limits, { weeklyMinimum: 0 })).toBe('When it has something to say');
  expect(rhythmText(limits, { weeklyMinimum: 2 })).toBe('At least 2 a week');
  expect(rhythmText(limits, { weeklyMaximum: 4 })).toBe('Up to 4 a week');
  expect(rhythmText({ ...limits, maxPostsPerDay: 2 }, { weeklyMinimum: 4, weeklyMaximum: 4 })).toBe(
    '4 a week, at most 2 a day',
  );
});
