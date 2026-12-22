import { expect, test } from 'bun:test';

import { routineState } from '@/app/routine-summary';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import {
  EMAIL_REPLY_ROUTINE,
  X_DISCOVERY_ROUTINE,
  X_PUBLISH_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';

type Arguments = Parameters<typeof routineState>;

function state(
  id: string,
  config: object,
  {
    connection = null,
    approvals = [],
    tools = [],
  }: { connection?: object | null; approvals?: string[]; tools?: string[] } = {},
) {
  const routine = channelRoutines().find((row) => row.id === id)!;
  return routineState(
    routine,
    config as Arguments[1],
    { connection, manualXReplyReview: false } as Arguments[2],
    true,
    new Set(approvals),
    new Set(tools),
  );
}
const connected = { username: 'orbit', aiReplyApprovedAt: new Date(), dmScopes: true };

test('one choice covers whether an activity runs and whether it asks', () => {
  const email = (setting: object) =>
    state(EMAIL_REPLY_ROUTINE, { routines: { [EMAIL_REPLY_ROUTINE]: setting } }).choice;
  expect(email({ enabled: false, mode: 'automatic' })).toBe('off');
  expect(email({ enabled: true, mode: 'disabled' })).toBe('read');
  expect(email({ enabled: true, mode: 'approval' })).toBe('ask');
  expect(email({ enabled: true, mode: 'automatic' })).toBe('auto');
});

test('an activity that is on names the one thing it still needs', () => {
  const config = { routines: { [X_PUBLISH_ROUTINE]: { enabled: true, mode: 'automatic' } } };
  expect(state(X_PUBLISH_ROUTINE, config).problem).toBe('Needs an X account');
  expect(state(X_PUBLISH_ROUTINE, config, { connection: connected }).problem).toBe(
    'Not allowed to post yet',
  );
  expect(
    state(X_PUBLISH_ROUTINE, config, { connection: connected, tools: [X_POST_ACTION] }),
  ).toMatchObject({ problem: undefined, summary: 'Works by itself' });
  expect(state(X_PUBLISH_ROUTINE, {}, {}).problem).toBeUndefined();
});

test('searching is on only while there is something to search for', () => {
  const settings = { connection: connected, tools: [X_REPLY_ACTION] };
  const routines = { [X_DISCOVERY_ROUTINE]: { mode: 'approval' } };
  expect(state(X_DISCOVERY_ROUTINE, { routines, xDiscoveryPaused: false }, settings).choice).toBe(
    'off',
  );
  const searching = { routines, xDiscoveryPaused: false, xSearchQueries: ['audit trail'] };
  expect(state(X_DISCOVERY_ROUTINE, searching, settings).choice).toBe('ask');
  expect(
    state(X_DISCOVERY_ROUTINE, { ...searching, xDiscoveryPaused: true }, settings).choice,
  ).toBe('off');
});

test('a rule that holds every post shows on an activity set to work by itself', () => {
  const config = { routines: { [X_PUBLISH_ROUTINE]: { enabled: true, mode: 'automatic' } } };
  expect(
    state(X_PUBLISH_ROUTINE, config, {
      connection: connected,
      approvals: [X_POST_ACTION],
      tools: [X_POST_ACTION],
    }),
  ).toMatchObject({ held: true, summary: 'Asks you first' });
});
