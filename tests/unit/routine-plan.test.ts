import { expect, test } from 'bun:test';

import { laterTimes, rhythmText, waitText } from '@/lib/routine-plan';

const monday = new Date('2026-06-01T10:00:00Z');
const nextMonday = new Date('2026-06-08T10:00:00Z');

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
  expect(rhythmText(limits, { weeklyMinimum: 3, weeklyMaximum: 5 })).toBe('3 to 5 a week');
  expect(rhythmText({ ...limits, maxPostsPerDay: 2 }, { weeklyMinimum: 4, weeklyMaximum: 4 })).toBe(
    '4 a week, at most 2 a day',
  );
});

test('later times follow the schedule up to the end of the view', () => {
  const days = (cadence: Parameters<typeof laterTimes>[1]) =>
    laterTimes(monday, cadence, 'UTC', nextMonday).map((at) => at.toISOString().slice(0, 13));
  expect(days({ every: 'hours', hours: 48 })).toEqual([
    '2026-06-03T10',
    '2026-06-05T10',
    '2026-06-07T10',
  ]);
  expect(days({ every: 'week', days: [2, 5], time: '09:00' })).toEqual([
    '2026-06-02T09',
    '2026-06-05T09',
  ]);
  expect(days(null)).toEqual([]);
});
