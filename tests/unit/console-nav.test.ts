import { expect, test } from 'bun:test';

import {
  consoleAgentId,
  consolePlace,
  listedAgents,
  PENDING_APPROVAL_COUNT_POLL_MS,
  resolvedPendingApprovalCount,
} from '@/lib/runtime/console-nav';

test('every console address belongs to one place in the navigation', () => {
  expect(consolePlace('/')).toBe('home');
  expect(consolePlace('/approvals')).toBe('approvals');
  expect(consolePlace('/people/abc')).toBe('people');
  expect(consolePlace('/agents/abc/abilities')).toBe('agents');
  expect(consolePlace('/knowledge/lib-1')).toBe('library');
  expect(consolePlace('/skills')).toBe('library');
  expect(consolePlace('/mcp')).toBe('library');
  expect(consolePlace('/evaluations/one')).toBe('settings');
  expect(consolePlace('/templates')).toBe('settings');
  expect(consolePlace('/agents-extra')).toBeUndefined();
  expect(consolePlace('/login')).toBeUndefined();
});

test('the navigation knows which agent is open', () => {
  expect(consoleAgentId('/agents/abc')).toBe('abc');
  expect(consoleAgentId('/agents/abc/activity/history')).toBe('abc');
  expect(consoleAgentId('/agents')).toBeUndefined();
  expect(consoleAgentId('/people/abc')).toBeUndefined();
});

test('a long list of agents stays short and always names the open one', () => {
  const agents = Array.from({ length: 12 }, (_, index) => ({ id: String(index) }));
  const ids = (openId?: string) => listedAgents(agents, openId).map(({ id }) => id);
  expect(listedAgents(agents.slice(0, 8), undefined)).toHaveLength(8);
  expect(ids()).toEqual(['0', '1', '2', '3', '4', '5', '6', '7']);
  expect(ids('3')).toEqual(ids());
  expect(ids('10')).toEqual(['0', '1', '2', '3', '4', '5', '6', '10']);
  expect(ids('deleted')).toEqual(ids());
});

test('resolvedPendingApprovalCount prefers a live fetch for the current server seed', () => {
  expect(resolvedPendingApprovalCount(3, null, null)).toBe(3);
  expect(resolvedPendingApprovalCount(3, 5, 3)).toBe(5);
  // Soft refresh supplied a newer seed; discard the stale live value until the next fetch.
  expect(resolvedPendingApprovalCount(1, 5, 3)).toBe(1);
});

test('pending approval poll interval stays a light background refresh', () => {
  expect(PENDING_APPROVAL_COUNT_POLL_MS).toBeGreaterThanOrEqual(10_000);
  expect(PENDING_APPROVAL_COUNT_POLL_MS).toBeLessThanOrEqual(60_000);
});
