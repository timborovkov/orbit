import { expect, test } from 'bun:test';

import { exchangeXToken, xAuthorizationUrl } from '@/lib/runtime/x/oauth';
import { xOriginalPost } from '@/lib/runtime/x/publication-input';
import { xRetryAt } from '@/lib/runtime/x/reply-provider';

test('X authorization uses PKCE and exchanges the code with the confidential app', async () => {
  const config = {
    X_OAUTH_CLIENT_ID: 'fixture-client',
    X_OAUTH_CLIENT_SECRET: 'fixture-secret',
    APP_URL: 'https://orbit.example.test',
  };
  const saved = Object.entries(config).map(([name]) => [name, process.env[name]] as const);
  Object.assign(process.env, config);
  try {
    const authorize = xAuthorizationUrl('fixture-state', 'fixture-challenge');
    expect(authorize?.origin).toBe('https://x.com');
    expect(Object.fromEntries(authorize?.searchParams ?? [])).toEqual({
      response_type: 'code',
      client_id: 'fixture-client',
      redirect_uri: 'https://orbit.example.test/api/x/oauth/callback',
      scope: 'tweet.read tweet.write users.read offline.access media.write',
      state: 'fixture-state',
      code_challenge: 'fixture-challenge',
      code_challenge_method: 'S256',
    });
    const stub: typeof fetch = Object.assign(
      (address: Parameters<typeof fetch>[0], init?: RequestInit) => {
        expect(String(address)).toBe('https://api.x.com/2/oauth2/token');
        expect(init?.method).toBe('POST');
        expect(new Headers(init?.headers).get('Authorization')).toBe(
          'Basic ' + Buffer.from('fixture-client:fixture-secret').toString('base64'),
        );
        expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
          grant_type: 'authorization_code',
          code: 'fixture-code',
          code_verifier: 'fixture-verifier',
          redirect_uri: 'https://orbit.example.test/api/x/oauth/callback',
        });
        return Promise.resolve(
          Response.json({
            access_token: 'fixture-access',
            refresh_token: 'fixture-refresh',
            expires_in: 7200,
            scope: 'tweet.read users.read tweet.write offline.access',
          }),
        );
      },
      { preconnect: fetch.preconnect },
    );
    expect(
      await exchangeXToken({ code: 'fixture-code', verifier: 'fixture-verifier' }, stub),
    ).toMatchObject({
      tokens: { access_token: 'fixture-access', refresh_token: 'fixture-refresh' },
    });
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('original posts refuse mentions and confirmed rate limits expose a retry time', () => {
  expect(xOriginalPost.safeParse('Public information').success).toBe(true);
  expect(xOriginalPost.safeParse('Hi @somebody').success).toBe(false);
  expect(xOriginalPost.safeParse('Hi ＠somebody').success).toBe(false);
  const limited = new Response(null, { status: 429, headers: { 'retry-after': '300' } });
  expect(xRetryAt(limited)?.getTime()).toBeGreaterThan(Date.now() + 299_000);
  expect(xRetryAt(new Response(null, { status: 503 }))).toBeUndefined();
});

test('weighted X post limits match CJK, emoji, NFC and shortened URLs', () => {
  for (const unit of ['界', '👨‍👩‍👧‍👦', '🙋🏽']) {
    expect(xOriginalPost.safeParse(unit.repeat(140)).success).toBe(true);
    expect(xOriginalPost.safeParse(unit.repeat(141)).success).toBe(false);
  }
  expect(xOriginalPost.safeParse('e\u0301'.repeat(280)).success).toBe(true);
  const url = 'https://example.com/' + 'p'.repeat(300);
  expect(xOriginalPost.safeParse('a'.repeat(256) + ' ' + url).success).toBe(true);
  expect(xOriginalPost.safeParse('a'.repeat(257) + ' ' + url).success).toBe(false);
});
