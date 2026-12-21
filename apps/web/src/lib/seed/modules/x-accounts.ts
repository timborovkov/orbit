import { encryptSecret } from '@/lib/runtime/secrets';
import { xReplySecretSubject } from '@/lib/runtime/x/oauth';
import { xReplyCredentials } from '@/lib/schema';
import { DEMO_AGENTS } from '@/lib/seed/ids';
import type { SeedModule } from '@/lib/seed/types';

export const xAccountsModule: SeedModule = {
  name: 'x-accounts',
  async apply({ tx, encryptionKeyConfigured, now }) {
    if (!encryptionKeyConfigured) return;
    for (const [agentId, userId, username] of [
      [DEMO_AGENTS.john, '50101', 'orbit_lantern'],
      [DEMO_AGENTS.sarah, '50102', 'orbit_compass'],
    ]) {
      await tx
        .insert(xReplyCredentials)
        .values({
          agentId,
          userId,
          username,
          encryptedToken: encryptSecret(xReplySecretSubject(agentId), 'orbit-demo-unusable'),
          // Demo fixtures never use the official X transport.
          revokedAt: now,
        })
        .onConflictDoNothing();
    }
  },
};
