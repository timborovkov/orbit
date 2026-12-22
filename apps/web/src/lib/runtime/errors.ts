import { isBudgetError } from '@/lib/budgets';

/** Messages from this class must be locally authored and safe to display to operators. */
export class ProviderInferenceError extends Error {}

export class MissingOpenRouterCredentialError extends Error {
  constructor() {
    super('Missing OpenRouter credential');
    this.name = 'MissingOpenRouterCredentialError';
  }
}

/**
 * Transient store/network failures that should return the job to the queue for retry
 * instead of being recorded as a final outcome.
 */
export class RetryableInfrastructureError extends Error {
  constructor(
    message = 'Transient infrastructure failure; the job will retry.',
    readonly retryAt?: Date,
  ) {
    super(message);
    this.name = 'RetryableInfrastructureError';
  }
}

export function isRetryableInfrastructureError(
  error: unknown,
): error is RetryableInfrastructureError {
  return error instanceof RetryableInfrastructureError;
}

/** Classify unexpected store failures as retryable without wrapping budget/retryable errors. */
export async function retryableStore<T>(op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (error) {
    if (isBudgetError(error) || isRetryableInfrastructureError(error)) throw error;
    throw new RetryableInfrastructureError();
  }
}
