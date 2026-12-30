import { expect, test } from 'bun:test';

import { agentSetup } from '@/lib/agent-setup';

const fresh = {
  hasModelKey: false,
  mission: '',
  instructions: '',
  hasChannel: false,
  liveBlocker: 'This version has not been checked yet.',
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
