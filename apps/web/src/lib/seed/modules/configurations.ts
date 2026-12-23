import { configurations } from '@/lib/schema';
import { demoConfigurations } from '@/lib/seed/catalog';
import { demoTime } from '@/lib/seed/clock';
import { DEMO_ACTOR } from '@/lib/seed/ids';
import { overwrite } from '@/lib/seed/overwrite';
import type { SeedModule } from '@/lib/seed/types';

export const configurationsModule: SeedModule = {
  name: 'configurations',
  async apply({ tx, now }) {
    await tx
      .insert(configurations)
      .values(
        demoConfigurations().map((row) => ({
          id: row.id,
          agentId: row.agentId,
          version: row.version,
          config: row.config,
          approvalSettings: row.approvalSettings,
          actor: DEMO_ACTOR,
          createdAt: demoTime(now, row.createdOffsetMs),
        })),
      )
      .onConflictDoUpdate({
        target: configurations.id,
        set: overwrite(configurations, [
          'agentId',
          'version',
          'config',
          'approvalSettings',
          'actor',
          'createdAt',
        ]),
      });
  },
};
