import { expect, test } from 'bun:test';

import { dmOptOut, dmPeer, dmReady, replyText } from '@/lib/runtime/x/dm/input';
import { sendDm } from '@/lib/runtime/x/dm/provider';
import { xAuthorizationUrl } from '@/lib/runtime/x/oauth';

test('DM identity, opt-out, and permission boundaries', () => {
  expect(dmPeer('9007199254740993-9007199254740994', '9007199254740994', '9007199254740993')).toBe(
    '9007199254740993',
  );
  for (const item of ['123', '1-2-3', '2-1', '1-1', '1-3'])
    expect(dmPeer(item, '1', '2')).toBeNull();
  for (const text of [
    'STOP',
    'please unsubscribe',
    'Please do not contact me again',
    'Leave me alone',
    'Please stop messaging me',
  ])
    expect(dmOptOut(text)).toBe(true);
  expect(dmOptOut('When does the bus stop?')).toBe(false);
  expect(dmReady(['tweet.read', 'dm.read'])).toBe(false);
  expect(replyText(replyText('hello'))).toBe(replyText('hello'));
});

test('DM scopes are opt-in, independent of baseline OAuth', () => {
  const before = { ...process.env };
  try {
    Object.assign(process.env, {
      X_OAUTH_CLIENT_ID: 'fixture',
      X_OAUTH_CLIENT_SECRET: 'fixture',
      APP_URL: 'http://localhost:3000',
    });
    expect(xAuthorizationUrl('s', 'c')?.searchParams.get('scope')).not.toContain('dm.');
    expect(xAuthorizationUrl('s', 'c', true)?.searchParams.get('scope')).toContain(
      'dm.read dm.write',
    );
  } finally {
    for (const k of ['X_OAUTH_CLIENT_ID', 'X_OAUTH_CLIENT_SECRET', 'APP_URL']) {
      if (before[k] === undefined) delete process.env[k];
      else process.env[k] = before[k];
    }
  }
});

test('DM write uses the conversation endpoint, validates the echo and retries only a confirmed rate limit', async () => {
  const signal = new AbortController().signal;
  const transport = async (input: RequestInfo | URL, init?: RequestInit) => {
    expect(String(input)).toBe('https://api.x.com/2/dm_conversations/1-2/messages');
    expect(init?.body).toBe('{"text":"fixture"}');
    return Response.json({ data: { dm_event_id: '123', dm_conversation_id: '1-2' } });
  };
  expect(await sendDm('token', '1-2', 'fixture', signal, transport as typeof fetch)).toMatchObject({
    ok: true,
    id: '123',
  });
  expect(
    await sendDm(
      'token',
      '1-2',
      'fixture',
      signal,
      (async () =>
        new Response(null, { status: 429, headers: { 'retry-after': '60' } })) as typeof fetch,
    ),
  ).toMatchObject({ ok: false, retryable: true });
  await expect(
    sendDm(
      'token',
      '1-2',
      'fixture',
      signal,
      (async () => new Response(null, { status: 503 })) as typeof fetch,
    ),
  ).rejects.toThrow();
});
