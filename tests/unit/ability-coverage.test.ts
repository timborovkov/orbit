import { expect, test } from 'bun:test';

import { routinePermissions } from '@/lib/routine-permissions';
import { channelGrantOptions } from '@/lib/runtime/channels/registry';
import { standaloneActions } from '@/lib/server/action-mode';

// A new action needs a row on the Abilities page before it can be granted there.
test('every action that can be granted has one row on the Abilities page', () => {
  const inRoutines = Object.values(routinePermissions).flat() as string[];
  const ownRow = ['browser.submit', 'email.introduction'];
  expect(
    channelGrantOptions()
      .map(({ type }) => type)
      .toSorted(),
  ).toEqual([...inRoutines, ...ownRow].toSorted());
  expect(standaloneActions().map(({ type }) => type)).toEqual(['browser.submit']);
});
