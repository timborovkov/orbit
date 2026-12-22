import { expect, test } from 'bun:test';

import { agentRoutines, type AgentRoutinesInput } from '@/app/agent-routines';
import { outOfCredits } from '@/app/routine-summary';
import { X_DM_ROUTINE, X_PUBLISH_ROUTINE, X_REPLY_ROUTINE } from '@/lib/runtime/routines/settings';
import { X_OUT_OF_CREDITS } from '@/lib/runtime/x/credits';
import { sendDm } from '@/lib/runtime/x/dm/provider';
import { searchRecentXPosts } from '@/lib/runtime/x/live';
import { createXPost } from '@/lib/runtime/x/reply-provider';

const signal = new AbortController().signal;
const unpaid = Object.assign(() => Promise.resolve(Response.json({}, { status: 402 })), {
  preconnect: fetch.preconnect,
});

test('searching, posting and messaging all name an empty X credit balance', async () => {
  await expect(
    searchRecentXPosts(
      { query: 'orbit', startTime: new Date(Date.now() - 3_600_000).toISOString(), maxResults: 10 },
      { token: 'fixture', fetch: unpaid, signal },
    ),
  ).rejects.toThrow(X_OUT_OF_CREDITS);
  expect(await createXPost('fixture', 'Hello', signal, unpaid)).toMatchObject({
    ok: false,
    retryable: false,
    error: X_OUT_OF_CREDITS,
  });
  expect(await sendDm('fixture', '1-2', 'Hello', signal, unpaid)).toMatchObject({
    ok: false,
    error: X_OUT_OF_CREDITS,
  });
});

function routines(mentionsPollResult: string | null, connection: object = {}) {
  const input = {
    lifecycle: 'live',
    config: { routines: {} },
    xAccount: {
      connection: {
        username: 'fixture',
        mentionsEnabled: true,
        mentionsPollResult,
        ownRepliesPollResult: null,
        dmPollResult: null,
        dmEnabledAt: new Date(),
        dmReplyMode: 'review',
        aiReplyApprovedAt: new Date(),
        dmScopes: true,
        revokedAt: null,
        ...connection,
      },
    },
    approvalTools: [],
    workspaceApprovalTools: [],
    enabledTools: ['x.reply', 'x_dm.reply', 'x.post'],
    board: { schedules: [] },
  } as unknown as AgentRoutinesInput;
  return new Map(agentRoutines(input).map((entry) => [entry.routine.id, entry]));
}

test('a routine whose last X call was refused for credits asks for attention', () => {
  const broke = routines(X_OUT_OF_CREDITS);
  expect(broke.get(X_REPLY_ROUTINE)).toMatchObject({ tone: 'problem', line: outOfCredits });
  expect(broke.get(X_DM_ROUTINE)?.state.problem).toBeUndefined();
  expect(routines('Mentions checked.').get(X_REPLY_ROUTINE)?.state.problem).toBeUndefined();
});

test('work with no lookup of its own reports what the lookups that are on ran into', () => {
  const problem = (connection: object) =>
    routines(X_OUT_OF_CREDITS, connection).get(X_PUBLISH_ROUTINE)?.state.problem;
  expect(problem({})).toBe(outOfCredits);
  // The last result of a lookup that was turned off since may be long out of date.
  expect(problem({ mentionsEnabled: false })).toBeUndefined();
});

test('credits come before other missing setup, but not before a lost connection', () => {
  const problem = (connection: object) =>
    routines(X_OUT_OF_CREDITS, connection).get(X_REPLY_ROUTINE)?.state.problem;
  expect(problem({ aiReplyApprovedAt: null })).toBe(outOfCredits);
  expect(problem({ revokedAt: new Date() })).toBe('Reconnect the X account');
});
