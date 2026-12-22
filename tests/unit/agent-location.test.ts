import { expect, test } from 'bun:test';

import { workspaceLocation } from '@/lib/agent-location';

const locate = (query: string, hash = '') => workspaceLocation(new URLSearchParams(query), hash);

test('links from before settings moved open where the setting lives now', () => {
  expect(locate('tab=configure&config=discovery')).toEqual({ tab: 'x-channel' });
  expect(locate('config=models')).toEqual({ tab: 'access', access: 'models' });
  expect(locate('tab=access&access=openrouter')).toEqual({ tab: 'access', access: 'models' });
  expect(locate('tab=access&access=feeds')).toEqual({ tab: 'x-channel' });
  expect(locate('tab=routines', '#routine-email.inbox')).toEqual({ tab: 'email-channel' });
  expect(locate('tab=playground&run=1')).toEqual({ tab: 'history' });
});

test('current links are left alone', () => {
  expect(locate('tab=configure')).toEqual({ tab: 'configure' });
  expect(locate('tab=access&access=budgets')).toEqual({ tab: 'access', access: 'budgets' });
  expect(locate('')).toEqual({ tab: null });
});
