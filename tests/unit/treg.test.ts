import { expect, test } from 'bun:test';

import { callTreg } from '@/lib/runtime/treg/client';
import { environmentTregKey } from '@/lib/runtime/treg/settings';
import {
  channelLabels,
  emptyToolDefaults,
  flowLabels,
  matchingException,
  resolveStartingAccess,
} from '@/lib/tool-access';
import { isTregOperation } from '@/lib/treg';

test('dispatches only the bound Treg lookup with the resolved key and filters provider output', async () => {
  const key = 'fixture-treg-key';
  const fetchRequest = ((input: string, init: RequestInit) => {
    expect(input).toBe('https://treg.to/call/treg.people.search');
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(new Headers(init.headers).get('x-treg-token')).toBe(key);
    expect(new Headers(init.headers).get('idempotency-key')).toBe('intent');
    expect(JSON.parse(String(init.body))).toEqual({ q: 'test researcher', limit: 3 });
    return Promise.resolve(
      Response.json({ output: { text: key }, raw: 'private', _treg: 'private' }),
    );
  }) as typeof fetch;
  const result = await callTreg(
    'treg.people.search',
    {
      q: 'test researcher',
      limit: 3,
      endpoint_id: 'other',
      headers: { Authorization: 'other' },
    },
    key,
    'intent',
    new AbortController().signal,
    fetchRequest,
  );
  expect(result).toEqual({ untrustedResult: '{"text":"[redacted]"}', truncated: false });
});

test('rejects unknown capabilities, invalid keys and oversized or malformed provider responses', async () => {
  expect(isTregOperation('call')).toBe(false);
  expect(isTregOperation('__proto__')).toBe(false);
  expect(environmentTregKey('')).toBeUndefined();
  expect(() => environmentTregKey('invalid key')).toThrow('valid team token');
  for (const response of [
    new Response('x'.repeat(2_000_001)),
    Response.json({ raw: 'missing output' }),
    new Response(null, { status: 401 }),
  ]) {
    await expect(
      callTreg(
        'treg.web.search',
        { q: 'example' },
        'test-key',
        'intent',
        new AbortController().signal,
        Object.assign(async () => response, fetch),
      ),
    ).rejects.toThrow();
  }
});

test('a grant inherits every stage, channel and flow while template overrides affect only matching exceptions', () => {
  const people = 'treg.people.search',
    web = 'web.read';
  const rule = { tool: people, flow: 'introductions' as const };
  const inherited = resolveStartingAccess(
    { ...emptyToolDefaults, grant: [people, web], exceptions: [rule] },
    { ...emptyToolDefaults, remove: [web] },
  );
  expect(inherited.enabledTools).toEqual([people]);
  for (const stage of ['evaluator', 'main'] as const) {
    for (const channel of Object.keys(channelLabels)) {
      for (const flow of Object.keys(flowLabels) as (keyof typeof flowLabels)[]) {
        expect(
          Boolean(matchingException(inherited.toolExceptions, people, { stage, channel, flow })),
        ).toBe(flow === 'introductions');
      }
    }
  }
  expect(
    matchingException(inherited.toolExceptions, people, {
      replay: true,
      flow: 'follow_up',
      introductionWork: true,
    }),
  ).toEqual(rule);
  expect(
    resolveStartingAccess(
      { ...emptyToolDefaults, exceptions: [rule] },
      { ...emptyToolDefaults, removeExceptions: [rule] },
    ).toolExceptions,
  ).toEqual([]);
});
