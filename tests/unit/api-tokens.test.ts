import { expect, test } from 'bun:test';

import { API_TOKEN_PREFIX, apiTokenActor, parseBearerToken } from '@/lib/api-tokens';
import { apiTokenInput, generateApiToken, hashApiToken } from '@/lib/server/api-tokens';

test('generated tokens are prefixed, high-entropy and parse back from a bearer header', () => {
  const first = generateApiToken();
  const second = generateApiToken();
  expect(first.token.startsWith(API_TOKEN_PREFIX)).toBe(true);
  expect(first.token).not.toBe(second.token);
  expect(first.hash).toMatch(/^[0-9a-f]{64}$/);
  expect(first.hash).toBe(hashApiToken(first.token));
  expect(first.token.startsWith(first.displayPrefix)).toBe(true);
  expect(first.displayPrefix.length).toBeLessThan(first.token.length - 32);
  expect(parseBearerToken(`Bearer ${first.token}`)).toBe(first.token);
  expect(parseBearerToken(`bearer\t${first.token} `)).toBe(first.token);
});

test('malformed or foreign authorization headers are rejected before any lookup', () => {
  const { token } = generateApiToken();
  for (const header of [
    null,
    '',
    token,
    `Basic ${token}`,
    `Bearer`,
    `Bearer ${token} extra`,
    `Bearer ${token}x`,
    `Bearer ${token.slice(0, -1)}`,
    `Bearer ghp_${'a'.repeat(43)}`,
    `Bearer ${API_TOKEN_PREFIX}${'a'.repeat(42)}!`,
  ])
    expect(parseBearerToken(header)).toBeNull();
});

test('token input requires a name, a known scope and an offered expiry', () => {
  expect(apiTokenInput.parse({ name: ' Laptop CLI ', scope: 'read', expiresInDays: '90' })).toEqual(
    { name: 'Laptop CLI', scope: 'read', expiresInDays: 90 },
  );
  expect(apiTokenInput.safeParse({ name: 'x', scope: 'owner', expiresInDays: 90 }).success).toBe(
    false,
  );
  expect(apiTokenInput.safeParse({ name: 'x', scope: 'admin', expiresInDays: 7 }).success).toBe(
    false,
  );
  expect(apiTokenInput.safeParse({ name: '  ', scope: 'read', expiresInDays: 30 }).success).toBe(
    false,
  );
  expect(apiTokenInput.safeParse({ name: 'x', scope: 'read', expiresInDays: null }).success).toBe(
    false,
  );
});

test('the audit actor names the token', () => {
  expect(apiTokenActor('Laptop CLI', 'orbit_pat_AbC123')).toBe(
    'Laptop CLI (API token orbit_pat_AbC123…)',
  );
});
