import { expect, test } from 'bun:test';

import { getAdminEmail, requireAdmin, requireScope } from '@/lib/auth';
import { runAsPrincipal, ScopeError, scopeIncludes } from '@/lib/principal';

const reader = { actor: 'Laptop CLI (API token)', scope: 'read', credentialId: 't1' } as const;

test('scopes are ordered read < operate < admin', () => {
  expect(scopeIncludes('admin', 'read')).toBe(true);
  expect(scopeIncludes('operate', 'operate')).toBe(true);
  expect(scopeIncludes('read', 'operate')).toBe(false);
  expect(scopeIncludes('operate', 'admin')).toBe(false);
});

test('an external caller resolves as the actor without reading cookies', async () => {
  await runAsPrincipal(reader, async () => {
    expect(await getAdminEmail()).toBe(reader.actor);
    expect(await requireAdmin()).toBe(reader.actor);
    expect(await requireScope('read')).toBe(reader.actor);
  });
});

test('an external caller without the scope is refused', async () => {
  await runAsPrincipal(reader, async () => {
    await expect(requireScope('operate')).rejects.toBeInstanceOf(ScopeError);
  });
});
