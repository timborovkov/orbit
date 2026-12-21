import { expect, test } from 'bun:test';

import { configurationDiff } from '@/lib/configuration-diff';

test('compares changed prompt lines and unordered approval tool membership', () => {
  expect(
    configurationDiff(
      { instructions: 'Keep\nOld\nTail', approvalTools: ['reply', 'email'] },
      { instructions: 'Keep\nNew\nTail', approvalTools: ['email', 'reply'] },
    ),
  ).toEqual([{ field: 'instructions', before: 'Old', after: 'New' }]);
  expect(configurationDiff(['reply'], ['email'], 'approvalTools')).toEqual([
    { field: 'approvalTools', before: 'reply', after: 'email' },
  ]);
});
