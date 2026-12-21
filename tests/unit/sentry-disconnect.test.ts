import { describe, expect, test } from 'bun:test';

import {
  isResponseDisconnectError,
  registerErrorCapture,
  reportFailure,
  sentryBeforeSend,
} from '@/lib/observability/errors';

function systemError(message: string, props: { code: string; syscall?: string }) {
  return Object.assign(new Error(message), props);
}

describe('web response disconnects', () => {
  test('recognizes client-closed Next.js RSC response writes', () => {
    expect(
      isResponseDisconnectError(new Error('The destination stream errored while writing data.')),
    ).toBe(true);
    expect(
      isResponseDisconnectError(systemError('write EPIPE', { code: 'EPIPE', syscall: 'write' })),
    ).toBe(true);
    expect(
      isResponseDisconnectError(
        systemError('write ECONNRESET', { code: 'ECONNRESET', syscall: 'write' }),
      ),
    ).toBe(true);
    const responseAborted = new Error('response aborted');
    responseAborted.name = 'ResponseAborted';
    expect(isResponseDisconnectError(responseAborted)).toBe(true);
    expect(
      isResponseDisconnectError(
        new Error('pipe failed', {
          cause: new Error('The destination stream errored while writing data.'),
        }),
      ),
    ).toBe(true);
    expect(
      isResponseDisconnectError(
        new AggregateError([new Error('The destination stream errored while writing data.')]),
      ),
    ).toBe(true);
  });

  test('keeps database socket resets and application failures reportable', () => {
    expect(
      isResponseDisconnectError(
        systemError('read ECONNRESET', { code: 'ECONNRESET', syscall: 'read' }),
      ),
    ).toBe(false);
    expect(isResponseDisconnectError(systemError('read ECONNRESET', { code: 'ECONNRESET' }))).toBe(
      false,
    );
    const abort = new Error('The operation was aborted');
    abort.name = 'AbortError';
    expect(isResponseDisconnectError(abort)).toBe(false);
    expect(isResponseDisconnectError(new Error('Failed to load agent workspace'))).toBe(false);
    expect(isResponseDisconnectError(new TypeError('Cannot read properties of undefined'))).toBe(
      false,
    );
    expect(isResponseDisconnectError(new Error('Simulation aborted by policy'))).toBe(false);
    expect(
      isResponseDisconnectError(systemError('Failed query: select 1', { code: '42P01' })),
    ).toBe(false);
  });
});

describe('worker and browser error reporting', () => {
  test('reportFailure still captures socket and abort errors from worker queues', () => {
    const captured: Array<{ operation: string; error?: unknown }> = [];
    registerErrorCapture((event) => {
      captured.push(event);
    });
    try {
      reportFailure(
        'worker.queue',
        { jobId: 'job_1' },
        systemError('read ECONNRESET', { code: 'ECONNRESET', syscall: 'read' }),
      );
      const abort = new Error('The operation was aborted');
      abort.name = 'AbortError';
      reportFailure('worker.dead_letter', {}, abort);
    } finally {
      registerErrorCapture(undefined);
    }

    expect(captured.map((event) => event.operation)).toEqual([
      'worker.queue',
      'worker.dead_letter',
    ]);
    expect(captured[0]?.error).toBeInstanceOf(Error);
    expect((captured[0]?.error as Error).message).toBe('read ECONNRESET');
    expect((captured[1]?.error as Error).name).toBe('AbortError');
  });

  test('sentryBeforeSend keeps socket and abort events while redacting them', () => {
    const event = sentryBeforeSend({
      message: 'read ECONNRESET with Bearer secret-token',
      exception: {
        values: [
          { type: 'Error', value: 'read ECONNRESET' },
          { type: 'AbortError', value: 'The operation was aborted' },
        ],
      },
      user: { email: 'admin@example.com' },
    });

    expect(event.exception?.values?.map((item) => item.value)).toEqual([
      'read ECONNRESET',
      'The operation was aborted',
    ]);
    expect(event.user).toBeUndefined();
    expect(JSON.stringify(event)).not.toMatch(/secret-token|admin@example.com/);
  });
});
