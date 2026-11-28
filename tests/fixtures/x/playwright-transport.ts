import { createHash } from 'node:crypto';

import accounts from './agent-accounts.json';

const realFetch = globalThis.fetch;
const fixtureToken = 'fixture-token-replacement';

globalThis.fetch = Object.assign(
  async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== 'https://api.x.com') return realFetch(input, init);
    const request = new Request(input, init);

    if (url.pathname === '/2/oauth2/token' && request.method === 'POST') {
      const body = new URLSearchParams(await request.text());
      const verifier = body.get('code_verifier') ?? '';
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      if (
        request.headers.get('Authorization') ===
          `Basic ${Buffer.from('fixture-web-client:fixture-web-secret').toString('base64')}` &&
        body.get('grant_type') === 'authorization_code' &&
        body.get('redirect_uri') === `${process.env.APP_URL}/api/x/oauth/callback` &&
        /^[\w-]{43}$/.test(verifier) &&
        body.get('code') === `fixture-${challenge}`
      ) {
        return Response.json({
          access_token: fixtureToken,
          refresh_token: 'fixture-browser-refresh',
          expires_in: 7200,
          scope: 'tweet.read tweet.write users.read offline.access',
        });
      }
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    }
    if (
      url.pathname === '/2/users/me' &&
      request.method === 'GET' &&
      request.headers.get('Authorization') === `Bearer ${fixtureToken}`
    ) {
      return Response.json({ data: accounts.accounts[fixtureToken] });
    }

    throw new Error('Unexpected X request in the browser fixture.');
  },
  { preconnect: realFetch.preconnect },
);
