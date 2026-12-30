import { expect, test } from 'bun:test';

import { hasMessage, requestText } from '@/lib/approvals/request-text';
import { runStatusLabel, runTitle } from '@/lib/run-status';

test('a request reads as what the agent wants to do', () => {
  expect(requestText({ actionType: 'email.send', recipients: ['ada@example.test'] })).toBe(
    'send an email to ada@example.test',
  );
  expect(requestText({ actionType: 'introduce', recipients: ['Ada', 'Lin'] })).toBe(
    'introduce Ada and Lin',
  );
  expect(requestText({ actionType: 'escalate', recipients: ['acct-1'] })).toBe(
    'hand acct-1 over to a person',
  );
  expect(requestText({ actionType: 'x.post', recipients: [] })).toBe('post on X');
});

test('a request names the author of a post, never the platform’s own id', () => {
  const post = { author: '@ops_lead', authorId: 'x:42' };
  expect(requestText({ actionType: 'x.reply', recipients: ['x:42'], ...post })).toBe(
    'reply on X to @ops_lead',
  );
  expect(requestText({ actionType: 'like', recipients: [], ...post })).toBe(
    'like a post by @ops_lead',
  );
  expect(requestText({ actionType: 'x.post', recipients: [], ...post })).toBe('post on X');
  expect(requestText({ actionType: 'x.reply', recipients: ['x:42'] })).toBe('reply on X');
  expect(requestText({ actionType: 'x.follow', recipients: ['x:42'] })).toBe('follow someone');
});

test('a request names who receives it, even when somebody else wrote the post', () => {
  const post = { author: '@ops_lead', authorId: 'x:42' };
  expect(requestText({ actionType: 'email.send', recipients: ['bob@example.test'], ...post })).toBe(
    'send an email to bob@example.test',
  );
  expect(requestText({ actionType: 'x.reply', recipients: ['x:7'], ...post })).toBe(
    'reply on X to someone other than @ops_lead',
  );
});

test('an introduction names both sides, or says the other one is still open', () => {
  const actionType = 'people.introduction.review';
  const id = '00000000-0000-4000-a000-000000000001';
  expect(
    requestText({ actionType, recipients: [id, id], author: 'Ada', introduces: ['Ada', 'Lin'] }),
  ).toBe('introduce Ada and Lin');
  expect(requestText({ actionType, recipients: [id, id], author: 'Ada' })).toBe(
    'introduce Ada to someone',
  );
  expect(requestText({ actionType, recipients: ['x:42'], author: 'Ada' })).toBe(
    'introduce Ada to someone',
  );
  expect(requestText({ actionType, recipients: [] })).toBe('introduce someone');
});

test('an action without a rewritten sentence still says what it is', () => {
  expect(requestText({ actionType: 'fixture.pay', recipients: ['Ada'] })).toBe('use fixture.pay');
});

test('a missing message shows only where one is expected', () => {
  expect(hasMessage('reply', null)).toBe(true);
  expect(hasMessage('like', null)).toBe(false);
  expect(hasMessage('like', 'Nice work')).toBe(true);
  expect(hasMessage('x.follow', 'Internal note')).toBe(false);
});

test('work is described without its stored names', () => {
  expect(runStatusLabel('awaiting_approval')).toBe('Waiting for you');
  expect(runStatusLabel('something_new')).toBe('something_new');
  expect(runTitle('X discovery post 9001 by @ada: Looking for a tool')).toBe('Looking for a tool');
  expect(runTitle('Where are my invoices?')).toBe('Where are my invoices?');
});
