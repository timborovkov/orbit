import { describe, expect, test } from 'bun:test';

import { callTreg } from '@/lib/runtime/treg/client';
import { environmentTregKey } from '@/lib/runtime/treg/settings';
import { isTregOperation } from '@/lib/treg';

test('dispatches only the bound Treg lookup with the resolved key and filters provider output', async () => {
  const key = 'fixture-treg-key';
  const fetchRequest = ((input: string, init: RequestInit) => {
    expect(input).toBe('https://treg.to/call/treg.people.search:free');
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(new Headers(init.headers).get('x-treg-token')).toBe(key);
    expect(new Headers(init.headers).get('idempotency-key')).toBe('intent:free');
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
        'treg.people.search',
        { q: 'example' },
        'test-key',
        'intent',
        new AbortController().signal,
        Object.assign(async () => response, fetch),
      ),
    ).rejects.toThrow();
  }
});

describe('free calls', () => {
  const refused = (code: string, status = 400) =>
    new Response('{}', { status, headers: { 'X-Treg-Error-Code': code } });
  const answer = (charge?: string) =>
    Response.json(
      { output: { found: true } },
      { headers: charge ? { 'X-Treg-Cost-Micro': charge } : {} },
    );

  async function look(ceiling: number | null, replies: (Response | Error)[]) {
    const sent: { url: string; cap: string | null; id: string | null }[] = [];
    const costs: (string | null)[] = [];
    const outcome = await callTreg(
      'treg.companies.enrich',
      { domain: 'example.com' },
      'fixture',
      'intent',
      new AbortController().signal,
      Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        sent.push({
          url: String(input).replace('https://treg.to/call/treg.companies.', ''),
          cap: headers.get('x-treg-route-max-cost'),
          id: headers.get('idempotency-key'),
        });
        const reply = replies.shift();
        if (!reply) throw new Error('Unexpected request');
        if (reply instanceof Error) throw reply;
        return reply;
      }, fetch),
      { ceiling, onCost: async (charge) => void costs.push(charge) },
    ).then(
      () => 'found',
      (error: Error) => error.message,
    );
    return { outcome, sent, costs };
  }
  const free = { url: 'enrich:free', cap: null, id: 'intent:free' };

  test('a free answer costs nothing, even with no money left to spend', async () => {
    expect(await look(0, [answer()])).toEqual({ outcome: 'found', sent: [free], costs: ['0'] });
  });

  test.each([refused('sponsored_not_offered'), refused('rate_limited', 429)])(
    'a refused free call is paid for, within the limit',
    async (refusal) => {
      expect(await look(20_000, [refusal, answer('740')])).toEqual({
        outcome: 'found',
        sent: [free, { url: 'enrich', cap: '0.02', id: 'intent' }],
        costs: ['740'],
      });
    },
  );

  test('a reached limit stops before the paid call and says why', async () => {
    const { outcome, sent, costs } = await look(0, [refused('rate_limited', 429)]);
    expect(outcome).toContain('no free calls left');
    expect({ sent, costs }).toEqual({ sent: [free], costs: ['0'] });
  });

  test.each([
    new Error('Connection lost'),
    new Response(null, { status: 502 }),
    refused('bad', 422),
  ])('any other failure of a free call never leads to a paid one', async (failure) => {
    const { outcome, sent, costs } = await look(null, [failure]);
    expect(outcome).not.toBe('found');
    expect({ sent, costs }).toEqual({ sent: [free], costs: ['0'] });
  });
});
