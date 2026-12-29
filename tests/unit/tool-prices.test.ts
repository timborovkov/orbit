import { expect, test } from 'bun:test';

import { channelRoutines } from '@/lib/runtime/channels/registry';
import { startingTools } from '@/lib/starting-tools';
import { groupTools, routinePrice, sharedPrice, toolPrice } from '@/lib/tool-prices';

test('every tool and routine an administrator can turn on shows what it costs', () => {
  expect(Object.keys(startingTools).filter((id) => !toolPrice(id))).toEqual([]);
  expect(channelRoutines().filter(({ id }) => !routinePrice(id))).toEqual([]);
});

test('web research is free only on the administrator’s own Firecrawl server', () => {
  expect(toolPrice('web.read', { keySource: 'keyless', treg: false })?.free).toBe(true);
  expect(toolPrice('web.read', { keySource: 'agent', treg: false })?.free).toBeUndefined();
  expect(toolPrice('x.post', { keySource: 'keyless', treg: false })?.free).toBeUndefined();
});

test('a tool Orbit has no price for shows none instead of looking free', () => {
  expect(toolPrice('mcp.unknown')).toBeUndefined();
});

test('grouping keeps every tool once, and one badge covers a group only when all prices match', () => {
  const ids = [...Object.keys(startingTools), 'skill:notes'];
  const groups = groupTools(ids);
  expect(groups.flatMap(({ tools }) => tools).toSorted()).toEqual(ids.toSorted());
  const shared = Object.fromEntries(groups.map((g) => [g.title, sharedPrice(g.tools)?.label]));
  expect(shared['Company and people data']).toBe('Free each day, then Treg balance');
  expect(shared['In Orbit']).toBe('Free');
  expect(shared.X).toBeUndefined();
  expect(shared.Skills).toBeUndefined();
});
