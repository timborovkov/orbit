import {
  redactSentryEvent,
  redactSentrySpan,
  safeOrbitTags,
  sanitizeError,
  type SentryLikeEvent,
} from '@/lib/observability/redact';

const failureOperations = {
  'web.request': 'Orbit web request failed',
  'worker.queue': 'Orbit worker queue operation failed',
  'worker.inference': 'Orbit model inference failed',
  'worker.settlement': 'Orbit inference cost settlement failed',
  'worker.dead_letter': 'Orbit job was dead-lettered',
  'worker.runtime': 'Orbit runtime fault',
} as const;

type FailureOperation = keyof typeof failureOperations;

export interface FailureCorrelation {
  agentId?: string;
  runId?: string;
  jobId?: string;
  lifecycle?: string;
  stage?: 'evaluator' | 'main';
  traceId?: string;
}

type Capture = (event: {
  operation: FailureOperation;
  message: string;
  error?: unknown;
  tags: Record<string, string>;
}) => void;

let capture: Capture | undefined;

export function registerErrorCapture(next: Capture | undefined) {
  capture = next;
}

export function reportFailure(
  operation: FailureOperation,
  correlation: FailureCorrelation = {},
  error?: unknown,
) {
  try {
    capture?.({
      operation,
      message: failureOperations[operation],
      error: error === undefined ? undefined : sanitizeError(error, failureOperations[operation]),
      tags: safeOrbitTags({
        operation,
        agent_id: correlation.agentId,
        run_id: correlation.runId,
        job_id: correlation.jobId,
        lifecycle: correlation.lifecycle,
        stage: correlation.stage,
        langfuse_trace_id: correlation.traceId,
      }),
    });
  } catch {
    console.warn('Orbit error reporter failed');
  }
}

const responseDisconnectCodes = new Set(['EPIPE', 'ECONNRESET', 'ECONNABORTED']);

const responseDisconnectMessages = new Set([
  'The destination stream errored while writing data.',
  'aborted',
  'Client closed request',
  'writable side was aborted',
]);

function isResponseDisconnectRecord(value: object) {
  if ('name' in value && value.name === 'ResponseAborted') return true;
  if ('message' in value && typeof value.message === 'string') {
    if (responseDisconnectMessages.has(value.message)) return true;
  }
  if (!('code' in value) || typeof value.code !== 'string') return false;
  if (!responseDisconnectCodes.has(value.code)) return false;
  const syscall = 'syscall' in value ? value.syscall : undefined;
  const message = 'message' in value && typeof value.message === 'string' ? value.message : '';
  return syscall === 'write' || message.startsWith('write ');
}

/**
 * True when the client closed the incoming HTTP connection while Next.js was writing its response.
 * Only the web app's onRequestError path should use this: database and worker socket resets
 * (read errors, or any error outside a response write) must still reach Sentry.
 */
export function isResponseDisconnectError(error: unknown): boolean {
  const seen = new Set<unknown>();
  const pending: unknown[] = [error];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined || current === null || seen.has(current)) continue;
    seen.add(current);
    if (typeof current === 'string') {
      if (responseDisconnectMessages.has(current)) return true;
      continue;
    }
    if (typeof current !== 'object') continue;
    if (isResponseDisconnectRecord(current)) return true;
    if ('cause' in current) pending.push(current.cause);
    if (current instanceof AggregateError) {
      for (const nested of current.errors) pending.push(nested);
    }
  }
  return false;
}

export function sentryBeforeSendSpan<
  T extends { name: string; attributes: Record<string, unknown> },
>(span: T): T {
  return redactSentrySpan(span);
}

export function sentryBeforeSend<T>(event: T): T {
  return redactSentryEvent(event as SentryLikeEvent) as T;
}
