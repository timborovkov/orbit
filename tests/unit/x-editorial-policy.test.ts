import { expect, test } from 'bun:test';

import { editorialPolicy, editorialRestriction } from '@/lib/runtime/x/editorial-policy';

const policy = editorialPolicy.parse({
  timezone: 'America/New_York',
  topics: 'Software',
  formatMix: 'Short takes',
  weeklyMinimum: 3,
  weeklyMaximum: 5,
  dailyLimit: 1,
  spacingHours: 0,
  quiet: { start: '23:00', end: '05:00' },
});
test('both occurrences of a repeated hour are quiet and the end is exclusive', () => {
  for (const at of ['2026-11-01T05:30Z', '2026-11-01T06:30Z'])
    expect(editorialRestriction(policy, [], new Date(at))).toContain('quiet hours');
  expect(editorialRestriction(policy, [], new Date('2026-11-01T10:00Z'))).toBeUndefined();
});
test('limits use the local calendar and spacing uses elapsed time', () => {
  const now = new Date('2026-06-01T12:00Z');
  expect(editorialRestriction(policy, [new Date('2026-06-01T02:00Z')], now)).toBeUndefined();
  expect(editorialRestriction(policy, [new Date('2026-06-01T06:00Z')], now)).toContain('daily');
  expect(
    editorialRestriction({ ...policy, spacingHours: 12 }, [new Date('2026-06-01T02:00Z')], now),
  ).toContain('spacing');
});
