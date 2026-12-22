import { expect, test } from 'bun:test';

import { pageLoadFailure } from '@/lib/runtime/browser/page-error';

const chromium = (code: string) => new Error(`page.goto: net::${code} at https://x.com/home`);
const emptyAnswer = chromium('ERR_HTTP_RESPONSE_CODE_FAILURE');
const timeout = Object.assign(new Error('page.goto: Timeout 30000ms exceeded.'), {
  name: 'TimeoutError',
});

test('a site that says no is reported as a refusal with its status', () => {
  for (const status of [401, 403, 451]) {
    const failure = pageLoadFailure('X', status, emptyAnswer);
    expect(failure?.refused).toBe(true);
    expect(failure?.message).toContain('X refused');
    expect(failure?.message).toContain(`HTTP ${status}`);
    expect(failure?.message).not.toContain('Try again later');
  }
});

test('rate limits, server errors and other answers keep their status but are not refusals', () => {
  for (const [status, words] of [
    [429, 'limiting requests'],
    [503, 'server error'],
    [404, 'did not open the page'],
  ] as const) {
    const failure = pageLoadFailure('X', status, emptyAnswer);
    expect(failure?.refused).toBe(false);
    expect(failure?.message).toContain(words);
    expect(failure?.message).toContain(`HTTP ${status}`);
  }
});

test('a load that got no error answer says whether it was slow, unreachable or blocked', () => {
  expect(pageLoadFailure('X', undefined, timeout)?.message).toContain('did not load in time');
  expect(pageLoadFailure('X', 200, timeout)?.message).toContain('did not load in time');
  expect(pageLoadFailure('X', undefined, chromium('ERR_CONNECTION_RESET'))?.message).toContain(
    'ERR_CONNECTION_RESET',
  );
  expect(pageLoadFailure('X', undefined, chromium('ERR_BLOCKED_BY_CLIENT'))?.message).toContain(
    'Orbit’s own safety checks',
  );
});

test('errors that are not about loading are left alone', () => {
  expect(pageLoadFailure('X', 403, new Error('Target page has been closed'))).toBeUndefined();
});

test('an error answer shown as a blank page is reported too, and a normal one is not', () => {
  expect(pageLoadFailure('X', 403)).toEqual(pageLoadFailure('X', 403, emptyAnswer));
  expect(pageLoadFailure('X', 200)).toBeUndefined();
  expect(pageLoadFailure('X', undefined)).toBeUndefined();
});
