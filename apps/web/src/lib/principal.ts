import { AsyncLocalStorage } from 'node:async_hooks';

/** Ordered: each scope includes the ones before it. */
export const SCOPES = ['read', 'operate', 'admin'] as const;
export type Scope = (typeof SCOPES)[number];

/**
 * A non-browser caller (API token or OAuth grant) authenticated by an external
 * management adapter. `actor` is the name recorded in audit rows.
 */
export type Principal = {
  actor: string;
  scope: Scope;
  credentialId: string;
};

export class ScopeError extends Error {
  constructor(readonly required: Scope) {
    super(`This operation needs the ${required} scope`);
    this.name = 'ScopeError';
  }
}

const store = new AsyncLocalStorage<Principal>();

/**
 * Run `work` as `principal`. `requireAdmin()` and `requireScope()` resolve to
 * it instead of the session cookie for everything awaited inside.
 */
export function runAsPrincipal<T>(principal: Principal, work: () => T): T {
  return store.run(principal, work);
}

export function currentPrincipal(): Principal | undefined {
  return store.getStore();
}

export function scopeIncludes(granted: Scope, required: Scope) {
  return SCOPES.indexOf(granted) >= SCOPES.indexOf(required);
}

/**
 * Refuses when the current call runs for an external principal without `scope`.
 * Mutation services call this themselves so no adapter can skip the registry's
 * check. Without a principal (browser session, worker, tests) it allows the
 * call: those entry points authorize on their own.
 */
export function requirePrincipalScope(scope: Scope) {
  const principal = currentPrincipal();
  if (principal && !scopeIncludes(principal.scope, scope)) throw new ScopeError(scope);
}
