import { configurationTags } from '@/lib/schema';
import { DEMO_AGENTS, DEMO_CONFIGS } from '@/lib/seed/ids';
import type { SeedModule } from '@/lib/seed/types';
export const versionTagsModule: SeedModule = {
  name: 'version-tags',
  async apply({ tx }) {
    await tx
      .insert(configurationTags)
      .values([
        { agentId: DEMO_AGENTS.john, name: 'baseline', configurationId: DEMO_CONFIGS.johnV1 },
        { agentId: DEMO_AGENTS.john, name: 'candidate', configurationId: DEMO_CONFIGS.johnV2 },
      ])
      .onConflictDoNothing();
  },
};
