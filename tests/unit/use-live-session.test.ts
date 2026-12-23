import { expect, test } from 'bun:test';

import { pollAfter } from '@/app/use-live-session';
import type { SessionView } from '@/lib/server/session-queries';

const session = (status: string, tasks: string[] = [], wakeAt: string | null = null) =>
  ({
    status,
    wakeAt,
    waiting: [],
    tasks: tasks.map((status) => ({ status })),
  }) as unknown as SessionView;

test('the page keeps looking while a delegated task can still report back', () => {
  expect(pollAfter(session('awake'))).toBe(500);
  expect(pollAfter(session('sleeping', [], '2026-01-01T00:00:00Z'))).toBe(3000);
  expect(pollAfter(session('sleeping', ['ended', 'awake']))).toBe(3000);
  // It waits to try again after an error.
  expect(pollAfter(session('sleeping', ['sleeping']))).toBe(3000);
  expect(pollAfter(session('sleeping', ['ended', 'failed']))).toBeNull();
});
