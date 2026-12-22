import { expect, test } from 'bun:test';

import { agentLinks } from '@/lib/agent-links';

test('pages of an agent have readable addresses and leave out what is not set', () => {
  expect(agentLinks.today('a')).toBe('/agents/a');
  expect(agentLinks.today('a', 'needs-you')).toBe('/agents/a#needs-you');
  expect(agentLinks.memory('a', 1)).toBe('/agents/a/memory');
  expect(agentLinks.memory('a', 2)).toBe('/agents/a/memory?page=2');
  expect(agentLinks.email('a', { page: 1, messagePage: 1 })).toBe('/agents/a/conversations#email');
  expect(agentLinks.xReplies('a', { history: false })).toBe('/agents/a/conversations#x-replies');
});

test('a link to one record names it for the page and points at it', () => {
  expect(agentLinks.run('a', 'r')).toBe('/agents/a/activity/history?run=r#run-r');
  expect(agentLinks.email('a', { thread: 't', message: 'm' })).toBe(
    '/agents/a/conversations?emailThread=t&emailMessage=m#message-m',
  );
  // A message of a conversation that no longer exists is still found by the request itself.
  expect(agentLinks.dms('a', { thread: null, intent: 'i' })).toBe(
    '/agents/a/conversations?dmIntent=i#dm-i',
  );
  expect(agentLinks.xReplies('a', { history: true, draft: 'd' })).toBe(
    '/agents/a/conversations?replyHistory=1&replyExample=d#x-reply-d',
  );
});

test('the origin of a request is its run, else its place in the log, else unknown', () => {
  expect(agentLinks.origin('a', { runId: 'r', logEntry: 4 })).toBe(agentLinks.run('a', 'r'));
  expect(agentLinks.origin('a', { runId: null, logEntry: 4 })).toBe(
    '/agents/a/activity?before=12#log-4',
  );
  expect(agentLinks.origin('a', { runId: null, logEntry: null })).toBeNull();
});
