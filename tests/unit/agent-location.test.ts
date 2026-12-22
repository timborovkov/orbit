import { expect, test } from 'bun:test';

import { workspaceLocation } from '@/lib/agent-location';

const locate = (query: string, hash = '') => workspaceLocation(new URLSearchParams(query), hash);

test('links from before settings moved open where the setting lives now', () => {
  expect(locate('tab=configure&config=discovery')).toEqual({
    tab: 'routines',
    routine: 'x.discovery',
  });
  expect(locate('config=models')).toEqual({ tab: 'access', access: 'models' });
  expect(locate('tab=access&access=openrouter')).toEqual({ tab: 'access', access: 'models' });
  expect(locate('tab=access&access=feeds')).toEqual({ tab: 'routines', routine: 'timeline' });
  expect(locate('tab=access', '#x-account')).toEqual({ tab: 'x-channel' });
  for (const link of ['tab=routines', 'tab=email-channel'])
    expect(locate(link, '#routine-email.inbox-heading')).toEqual({
      tab: 'routines',
      routine: 'email.inbox',
    });
  expect(locate('tab=x-channel', '#following-strategy')).toEqual({
    tab: 'routines',
    routine: 'x.following',
  });
  expect(locate('tab=playground&run=1')).toEqual({ tab: 'history' });
});

test('current links are left alone', () => {
  expect(locate('tab=configure')).toEqual({ tab: 'configure' });
  expect(locate('tab=access&access=budgets')).toEqual({ tab: 'access', access: 'budgets' });
  expect(locate('tab=routines&routine=x.publication')).toEqual({
    tab: 'routines',
    routine: 'x.publication',
  });
  expect(locate('tab=x-channel')).toEqual({ tab: 'x-channel' });
  expect(locate('')).toEqual({ tab: null });
});
