import { describe, expect, test } from 'bun:test';

import { isClientDisconnectError, sentryBeforeSend } from '@/lib/observability/errors';

describe('client disconnect errors', () => {
  test('recognizes aborted Next.js RSC pipes and socket resets', () => {
    expect(
      isClientDisconnectError(new Error('The destination stream errored while writing data.')),
    ).toBe(true);
    const abort = new Error('The operation was aborted');
    abort.name = 'AbortError';
    expect(isClientDisconnectError(abort)).toBe(true);
    const reset = new Error('read ECONNRESET');
    (reset as Error & { code: string }).code = 'ECONNRESET';
    expect(isClientDisconnectError(reset)).toBe(true);
    expect(
      isClientDisconnectError(
        new Error('pipe failed', {
          cause: new Error('The destination stream errored while writing data.'),
        }),
      ),
    ).toBe(true);
    expect(
      isClientDisconnectError(
        new AggregateError([new Error('The destination stream errored while writing data.')]),
      ),
    ).toBe(true);
  });

  test('does not hide thrown render or request failures', () => {
    expect(isClientDisconnectError(new Error('Failed to load agent workspace'))).toBe(false);
    expect(isClientDisconnectError(new TypeError('Cannot read properties of undefined'))).toBe(
      false,
    );
    expect(isClientDisconnectError(new Error('Simulation aborted by policy'))).toBe(false);
    const query = new Error('Failed query: select * from agents');
    (query as Error & { code: string }).code = '42P01';
    expect(isClientDisconnectError(query)).toBe(false);
  });
});

describe('sentryBeforeSend disconnect filtering', () => {
  test('drops destination-stream abort events and still redacts real failures', () => {
    expect(
      sentryBeforeSend(
        {
          exception: {
            values: [
              { type: 'Error', value: 'The destination stream errored while writing data.' },
            ],
          },
        },
        { originalException: new Error('The destination stream errored while writing data.') },
      ),
    ).toBeNull();
    expect(
      sentryBeforeSend({
        exception: { values: [{ type: 'AbortError', value: 'The operation was aborted' }] },
      }),
    ).toBeNull();

    const event = sentryBeforeSend({
      message: 'Bearer secret-token failed',
      exception: { values: [{ type: 'Error', value: 'Failed to load agent workspace' }] },
      user: { email: 'admin@example.com' },
    });
    expect(event).not.toBeNull();
    expect(event?.exception?.values?.[0]?.value).toBe('Failed to load agent workspace');
    expect(event?.user).toBeUndefined();
    expect(JSON.stringify(event)).not.toMatch(/secret-token|admin@example.com/);
  });
});
