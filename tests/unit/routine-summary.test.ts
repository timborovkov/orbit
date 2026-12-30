import { expect, test } from 'bun:test';

import { routineState } from '@/app/routine-summary';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import { EMAIL_SEND_ACTION } from '@/lib/runtime/outbound/types';
import {
  EMAIL_REPLY_ROUTINE,
  X_DISCOVERY_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { X_ENGAGE_GRANT, X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';

type Arguments = Parameters<typeof routineState>;

function state(
  id: string,
  {
    config = {},
    connection = null,
    byHand = false,
    mailbox = true,
    asks = [],
    workspaceAsks = [],
    may = [],
  }: {
    config?: object;
    connection?: object | null;
    byHand?: boolean;
    mailbox?: boolean;
    asks?: string[];
    workspaceAsks?: string[];
    may?: string[];
  } = {},
) {
  const routine = channelRoutines().find((row) => row.id === id)!;
  return routineState(
    routine,
    config as Arguments[1],
    { connection, manualXReplyReview: byHand } as Arguments[2],
    mailbox,
    { own: new Set(asks), workspace: new Set(workspaceAsks) },
    new Set(may),
  );
}
const connected = { username: 'orbit', aiReplyApprovedAt: new Date(), dmScopes: true };

test('one choice covers whether the agent may do something and whether it asks', () => {
  const email = (options: Parameters<typeof state>[1]) =>
    state(EMAIL_REPLY_ROUTINE, options).choice;
  const may = [EMAIL_SEND_ACTION];
  expect(email({ may, mailbox: false })).toBe('off');
  expect(email({})).toBe('read');
  expect(email({ may, asks: may })).toBe('ask');
  expect(email({ may })).toBe('auto');
});

test('an old routine mode has no say any more', () => {
  const config = { routines: { [X_PUBLISH_ROUTINE]: { enabled: true, mode: 'automatic' } } };
  expect(state(X_PUBLISH_ROUTINE, { config, connection: connected }).choice).toBe('off');
});

test('an activity that is on names the one thing it still needs', () => {
  const may = [X_POST_ACTION];
  expect(state(X_PUBLISH_ROUTINE, { may }).problem).toBe('Needs an X account');
  expect(state(X_PUBLISH_ROUTINE, { may, connection: connected })).toMatchObject({
    problem: undefined,
    summary: 'Works by itself',
  });
  expect(
    state(X_REPLY_ROUTINE, {
      may: [X_REPLY_ACTION],
      config: { routines: { [X_REPLY_ROUTINE]: { enabled: true } } },
      connection: { ...connected, aiReplyApprovedAt: null },
    }).problem,
  ).toBe('Needs X’s approval for AI replies');
  expect(state(X_PUBLISH_ROUTINE).problem).toBeUndefined();
});

test('joining conversations and answering people are allowed separately', () => {
  const settings = { connection: connected, may: [X_ENGAGE_GRANT], asks: [X_ENGAGE_GRANT] };
  const config = { routines: { [X_REPLY_ROUTINE]: { enabled: true } } };
  expect(state(X_DISCOVERY_ROUTINE, { ...settings, config }).choice).toBe('ask');
  expect(state(X_REPLY_ROUTINE, { ...settings, config }).choice).toBe('read');
});

test('looking for conversations that was switched off shows as off whatever is allowed', () => {
  const paused = { config: { xDiscoveryPaused: true }, connection: connected };
  expect(state(X_DISCOVERY_ROUTINE, { ...paused, may: [X_ENGAGE_GRANT] }).choice).toBe('off');
});

test('replies the administrator posts by hand count as asking', () => {
  const byHand = { byHand: true, connection: connected };
  expect(state(X_DISCOVERY_ROUTINE, byHand)).toMatchObject({
    choice: 'ask',
    summary: 'You post the replies',
  });
  expect(state(X_DISCOVERY_ROUTINE, { ...byHand, config: { xDiscoveryPaused: true } }).choice).toBe(
    'off',
  );
});

test('a workspace rule that holds every post shows on an activity set to work by itself', () => {
  expect(
    state(X_PUBLISH_ROUTINE, {
      connection: connected,
      workspaceAsks: [X_POST_ACTION],
      may: [X_POST_ACTION],
    }),
  ).toMatchObject({ choice: 'auto', held: true, summary: 'Asks you first' });
});
