import { createHmac, timingSafeEqual } from 'node:crypto';

import { derivedKey } from '@/lib/runtime/secrets';

/**
 * The worker serves live frames and takeover only on the private network. Each request carries
 * a short-lived token for one agent, method and path that the web service signs after
 * authenticating the admin, so a token for watching cannot start a takeover.
 */
const tokenTtlMs = 60_000;

export type BrowserLiveTarget = { agentId: string; method: string; path: string };

function signature({ agentId, method, path }: BrowserLiveTarget, expires: number) {
  return createHmac('sha256', derivedKey('orbit-browser-live'))
    .update(`${method} /agents/${agentId}/${path} ${expires}`)
    .digest('base64url');
}

export function browserLiveToken(target: BrowserLiveTarget, now = Date.now()) {
  const expires = now + tokenTtlMs;
  return `${expires}.${signature(target, expires)}`;
}

export function verifyBrowserLiveToken(
  target: BrowserLiveTarget,
  token: string | null,
  now = Date.now(),
) {
  const [expiresText, given] = (token ?? '').split('.');
  const expires = Number(expiresText);
  if (!given || !Number.isSafeInteger(expires) || expires < now || expires > now + tokenTtlMs)
    return false;
  const expected = Buffer.from(signature(target, expires));
  const actual = Buffer.from(given);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
