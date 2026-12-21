import { createHmac, timingSafeEqual } from 'node:crypto';

import { derivedKey } from '@/lib/runtime/secrets';

/**
 * The worker serves live frames and takeover only on the private network. Each request carries
 * a short-lived token for one agent that the web service signs after authenticating the admin.
 */
const tokenTtlMs = 60_000;

function signature(agentId: string, expires: number) {
  return createHmac('sha256', derivedKey('orbit-browser-live'))
    .update(`${agentId}.${expires}`)
    .digest('base64url');
}

export function browserLiveToken(agentId: string, now = Date.now()) {
  const expires = now + tokenTtlMs;
  return `${expires}.${signature(agentId, expires)}`;
}

export function verifyBrowserLiveToken(agentId: string, token: string | null, now = Date.now()) {
  const [expiresText, given] = (token ?? '').split('.');
  const expires = Number(expiresText);
  if (!given || !Number.isSafeInteger(expires) || expires < now || expires > now + tokenTtlMs)
    return false;
  const expected = Buffer.from(signature(agentId, expires));
  const actual = Buffer.from(given);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
