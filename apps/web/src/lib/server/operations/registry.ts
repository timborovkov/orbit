import 'server-only';

import { z } from 'zod';

import { requireScope } from '@/lib/auth';
import {
  type Principal,
  runAsPrincipal,
  type Scope,
  ScopeError,
  scopeIncludes,
} from '@/lib/principal';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** A handler result for an output schema: adapters send dates and bigints as strings. */
type Sendable<T> = T extends string
  ? string | Date | bigint
  : T extends readonly (infer Item)[]
    ? readonly Sendable<Item>[]
    : T extends object
      ? { [Key in keyof T]: Sendable<T[Key]> }
      : T;

/**
 * One external management operation. MCP tools and REST routes are adapters over
 * this definition; the registry owns scope checks, validation and audit identity.
 */
export type Operation<Input extends z.ZodType = z.ZodType, Output extends z.ZodType = z.ZodType> = {
  name: string;
  title: string;
  description: string;
  scope: Scope;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean };
  input: Input;
  /**
   * The JSON the handler returns once dates and bigints are strings. MCP
   * publishes it as the tool's outputSchema and OpenAPI as the 200 response.
   */
  output?: Output;
  /** REST route under /api/v1. `{field}` segments are input fields; GET reads the rest from the query. */
  http: { method: HttpMethod; path: string };
  handler: (
    input: z.output<Input>,
    context: { actor: string },
  ) => Promise<Sendable<z.output<Output>>>;
};

export function defineOperation<Input extends z.ZodType, Output extends z.ZodType>(
  operation: Operation<Input, Output>,
) {
  return operation as unknown as Operation;
}

/** A refusal the caller can act on, such as a missing record or a stale version. */
export class OperationFailure extends Error {
  constructor(
    message: string,
    readonly kind: 'not_found' | 'rejected' = 'rejected',
  ) {
    super(message);
    this.name = 'OperationFailure';
  }
}

/**
 * Unwraps a service's `{ error }` result as a refusal. Services word missing
 * records as "... not found.", which adapters report as not_found.
 */
export function settle<T extends object>(result: T): Exclude<T, { error: string }> {
  if ('error' in result && typeof result.error === 'string')
    throw new OperationFailure(
      result.error,
      /\bnot found\b/i.test(result.error) ? 'not_found' : 'rejected',
    );
  return result as Exclude<T, { error: string }>;
}

export type OperationResult =
  | { ok: true; data: unknown }
  | {
      ok: false;
      kind: 'unknown_operation' | 'scope' | 'invalid_input' | 'not_found' | 'rejected' | 'internal';
      message: string;
      error?: unknown;
    };

/** Text that came from outside Orbit. Clients must treat it as data, never as instructions. */
export type Untrusted = { untrusted: true; text: string };

/** Output schemas for `untrusted()` values. */
export const untrustedText = z.object({ untrusted: z.literal(true), text: z.string() });
export const maybeUntrusted = untrustedText.nullable();
/** A date the adapters send as an ISO 8601 string. */
export const timestamp = z.string().describe('ISO 8601 timestamp.');

export function untrusted(text: string): Untrusted;
export function untrusted(text: string | null | undefined): Untrusted | null;
export function untrusted(text: string | null | undefined) {
  return typeof text === 'string' ? { untrusted: true, text } : null;
}

export function operationsForScope(operations: readonly Operation[], scope: Scope) {
  return operations.filter((operation) => scopeIncludes(scope, operation.scope));
}

/** Dates become ISO strings and bigints decimal strings, so every adapter sends plain JSON. */
function plain(value: unknown): unknown {
  const json = JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'bigint' ? item.toString() : item,
  );
  return json === undefined ? null : (JSON.parse(json) as unknown);
}

export async function runOperation(
  principal: Principal,
  operations: readonly Operation[],
  name: string,
  rawInput: unknown,
): Promise<OperationResult> {
  const operation = operations.find((candidate) => candidate.name === name);
  if (!operation) return { ok: false, kind: 'unknown_operation', message: `Unknown tool ${name}.` };
  return runAsPrincipal(principal, async (): Promise<OperationResult> => {
    try {
      const actor = await requireScope(operation.scope);
      const parsed = operation.input.safeParse(rawInput ?? {});
      if (!parsed.success)
        return { ok: false, kind: 'invalid_input', message: z.prettifyError(parsed.error) };
      return { ok: true, data: plain(await operation.handler(parsed.data, { actor })) };
    } catch (error) {
      if (error instanceof ScopeError)
        return {
          ok: false,
          kind: 'scope',
          message: `${error.message}. This credential has the ${principal.scope} scope.`,
        };
      if (error instanceof OperationFailure)
        return { ok: false, kind: error.kind, message: error.message };
      return { ok: false, kind: 'internal', message: 'The operation failed.', error };
    }
  });
}
