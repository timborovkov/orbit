import { expect, test } from 'bun:test';

import { agentClock, agentTimeZone } from '@/lib/runtime/agent-clock';
import {
  editorialPolicy,
  editorialRestriction,
  nextEditorialOpportunity,
} from '@/lib/runtime/x/editorial-policy';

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

test('editorial cadence varies and respects local posting windows across DST', () => {
  const now = new Date('2026-10-31T12:00Z');
  const settings = { ...policy, preferred: { start: '09:00', end: '10:00' } };
  const early = nextEditorialOpportunity(settings, now, () => 0);
  const late = nextEditorialOpportunity(settings, now, () => 1);
  expect(early.toISOString()).toBe('2026-11-02T14:00:00.000Z');
  expect(late.getTime()).toBeGreaterThanOrEqual(early.getTime());
  expect(nextEditorialOpportunity(policy, now, () => 1).getTime()).toBeGreaterThan(
    nextEditorialOpportunity(policy, now, () => 0).getTime(),
  );
});

test('agent clock uses the publishing timezone across midnight and defaults to UTC', () => {
  const config = {
    routines: { 'x.publication': { editorialPolicy: { ...policy, timezone: 'Europe/Kyiv' } } },
  };
  const now = new Date('2026-12-01T23:05:00Z');
  expect(agentClock(agentTimeZone(config), now)).toMatch(
    /Europe\/Kyiv: .*2 December 2026.*01:05:00/,
  );
  expect(agentClock(agentTimeZone({}), now)).toMatch(/UTC: .*1 December 2026.*23:05:00/);
});
