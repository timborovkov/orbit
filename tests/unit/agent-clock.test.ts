import { expect, test } from 'bun:test';

import { agentClock, agentTimeZone } from '@/lib/runtime/agent-clock';
import { windowEnd } from '@/lib/runtime/time-zone';

test('both occurrences of a repeated hour are quiet and the end is exclusive', () => {
  const end = (at: string) =>
    windowEnd(new Date(at), { start: '23:00', end: '05:00' }, 'America/New_York')?.toISOString();
  for (const at of ['2026-11-01T05:30Z', '2026-11-01T06:30Z'])
    expect(end(at)).toBe('2026-11-01T10:00:00.000Z');
  expect(end('2026-11-01T10:00Z')).toBeUndefined();
});

test('quiet hours that ended inside a repeated hour do not begin again with an end in the past', () => {
  const end = (at: string) =>
    windowEnd(new Date(at), { start: '23:00', end: '01:30' }, 'America/New_York')?.toISOString();
  expect(end('2026-11-01T05:10Z')).toBe('2026-11-01T05:30:00.000Z');
  expect(end('2026-11-01T06:10Z')).toBeUndefined();
});

test('the clock uses the time zone of the agent across midnight and defaults to UTC', () => {
  const now = new Date('2026-12-01T23:05:00Z');
  expect(agentClock(agentTimeZone({ timeZone: 'Europe/Kyiv' }), now)).toMatch(
    /Europe\/Kyiv: .*2 December 2026.*01:05:00/,
  );
  expect(agentClock(agentTimeZone({}), now)).toMatch(/UTC: .*1 December 2026.*23:05:00/);
});
