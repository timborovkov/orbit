import { encryptCredential } from '@/lib/runtime/secrets';
import { credentials } from '@/lib/schema';
import { demoAgents } from '@/lib/seed/catalog';
import { overwrite } from '@/lib/seed/overwrite';
import type { SeedModule } from '@/lib/seed/types';

/**
 * Optional fake OpenRouter keys for agents that declare them.
 * Skipped when ORBIT_ENCRYPTION_KEY is unset so the Settings page still renders
 * the "not connected" state cleanly.
 */
export const credentialsModule: SeedModule = {
  name: 'credentials',
  async apply({ tx, encryptionKeyConfigured }) {
    if (!encryptionKeyConfigured) return;
    const rows = demoAgents().flatMap(({ id, fakeOpenRouterKey }) =>
      fakeOpenRouterKey
        ? [{ agentId: id, encryptedKey: encryptCredential(id, fakeOpenRouterKey) }]
        : [],
    );
    if (!rows.length) return;
    await tx
      .insert(credentials)
      .values(rows)
      .onConflictDoUpdate({
        target: credentials.agentId,
        set: overwrite(credentials, ['encryptedKey']),
      });
  },
};
