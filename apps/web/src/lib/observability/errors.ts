import {
  redactSentryEvent,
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

const disconnectCodes = new Set([
  'EPIPE',
  'ECONNRESET',
  'ECONNABORTED',
  'ERR_STREAM_PREMATURE_CLOSE',
]);

const disconnectNames = new Set(['AbortError', 'ResponseAborted']);

const disconnectMessages = new Set([
  'The destination stream errored while writing data.',
  'aborted',
  'This operation was aborted',
  'The operation was aborted',
  'The operation was aborted.',
  'Client closed request',
  'socket hang up',
  'writable side was aborted',
  'write EPIPE',
  'read EPIPE',
  'write ECONNRESET',
  'read ECONNRESET',
]);

function isDisconnectText(value: string) {
  if (disconnectMessages.has(value)) return true;
  const stripped = /^(?:[A-Za-z][\w.]*: )(.*)$/.exec(value)?.[1];
  return stripped !== undefined && disconnectMessages.has(stripped);
}

function isDisconnectRecord(value: object) {
  if ('name' in value && typeof value.name === 'string' && disconnectNames.has(value.name)) {
    return true;
  }
  if ('code' in value && typeof value.code === 'string' && disconnectCodes.has(value.code)) {
    return true;
  }
  return 'message' in value && typeof value.message === 'string' && isDisconnectText(value.message);
}

/** True when the client aborted or reset the HTTP response Next.js was still piping. */
export function isClientDisconnectError(error: unknown): boolean {
  const seen = new Set<unknown>();
  const pending: unknown[] = [error];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined || current === null || seen.has(current)) continue;
    seen.add(current);
    if (typeof current === 'string') {
      if (isDisconnectText(current)) return true;
      continue;
    }
    if (typeof current !== 'object') continue;
    if (isDisconnectRecord(current)) return true;
    if ('cause' in current) pending.push(current.cause);
    if (current instanceof AggregateError) {
      for (const nested of current.errors) pending.push(nested);
    }
  }
  return false;
}

function sentryEventIsClientDisconnect(event: unknown) {
  if (!event || typeof event !== 'object') return false;
  const candidate = event as SentryLikeEvent;
  if (candidate.message && isDisconnectText(candidate.message)) return true;
  for (const item of candidate.exception?.values ?? []) {
    if (item.type && disconnectNames.has(item.type)) return true;
    if (item.value && isDisconnectText(item.value)) return true;
  }
  return false;
}

export function sentryBeforeSend<T>(event: T, hint?: { originalException?: unknown }): T | null {
  if (isClientDisconnectError(hint?.originalException) || sentryEventIsClientDisconnect(event)) {
    return null;
  }
  return redactSentryEvent(event as SentryLikeEvent) as T;
}
