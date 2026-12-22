import { describe, expect, test } from 'bun:test';

import { workspaceLocation } from '@/lib/agent-location';
import { agentSetup } from '@/lib/agent-setup';

const fresh = {
  hasModelKey: false,
  mission: '',
  instructions: '',
  hasChannel: false,
  liveBlocker: 'This version has not completed a run yet.',
  lifecycle: 'shadow',
} as const;

test('setup walks from the model key to going live', () => {
  const answers = [
    { hasModelKey: true },
    { mission: 'Help customers.', instructions: 'Be brief.' },
    { hasChannel: true },
    { liveBlocker: null },
    { lifecycle: 'live' as const },
  ];
  let state: Parameters<typeof agentSetup>[0] = fresh;
  const next = [agentSetup(state).next];
  const ready = [agentSetup(state).ready];
  for (const answer of answers) {
    state = { ...state, ...answer };
    next.push(agentSetup(state).next);
    ready.push(agentSetup(state).ready);
  }
  expect(next).toEqual(['model', 'brief', 'channel', 'try', 'live', undefined]);
  expect(ready).toEqual([false, false, false, false, true, true]);
});

test('a mission without instructions is not a finished brief', () => {
  const setup = agentSetup({ ...fresh, hasModelKey: true, mission: 'Help.', instructions: '  ' });
  expect(setup.next).toBe('brief');
});

describe('old workspace links open where the setting lives now', () => {
  for (const [link, expected] of [
    ['?tab=configure', { tab: 'configure' }],
    ['?tab=configure&config=discovery', { tab: 'routines', routine: 'x.discovery' }],
    ['?config=models', { tab: 'access', access: 'models' }],
    ['?tab=routines', { tab: 'routines' }],
    ['?tab=routines#routine-email.inbox-heading', { tab: 'routines', routine: 'email.inbox' }],
    ['?tab=access&access=feeds', { tab: 'routines', routine: 'timeline' }],
    ['?tab=access&access=approvals#x-account', { tab: 'x-channel' }],
    ['?tab=access&access=budgets', { tab: 'access', access: 'budgets' }],
    ['?tab=playground&run=1', { tab: 'history' }],
  ] as const)
    test(link, () => {
      const url = new URL(link, 'http://localhost/agents/1');
      expect(workspaceLocation(url.searchParams, url.hash)).toEqual(expected);
    });
});
