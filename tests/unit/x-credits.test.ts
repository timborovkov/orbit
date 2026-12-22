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

function routines(connection: object) {
  const input = {
    lifecycle: 'live',
    config: { routines: {} },
    xAccount: {
      connection: {
        username: 'fixture',
        mentionsEnabled: true,
        outOfCreditsAt: null,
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

test('an empty X balance stands in the way of every kind of X work', () => {
  const broke = routines({ outOfCreditsAt: new Date() });
  for (const id of [X_REPLY_ROUTINE, X_DM_ROUTINE, X_PUBLISH_ROUTINE])
    expect(broke.get(id)).toMatchObject({ tone: 'problem', state: { problem: outOfCredits } });
  expect(routines({}).get(X_REPLY_ROUTINE)?.state.problem).toBeUndefined();
});

test('credits come before other missing setup, but not before a lost connection', () => {
  const problem = (connection: object) =>
    routines({ outOfCreditsAt: new Date(), ...connection }).get(X_REPLY_ROUTINE)?.state.problem;
  expect(problem({ aiReplyApprovedAt: null })).toBe(outOfCredits);
  expect(problem({ revokedAt: new Date() })).toBe('Reconnect the X account');
});
