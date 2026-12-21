import { eq } from 'drizzle-orm';

import { budgetDefaults } from '@/lib/budgets';
import { agents, configurations, emailMailboxes, sourceEvents, templates } from '@/lib/schema';
import { DEMO_ACTOR, DEMO_AGENTS, DEMO_CONFIGS } from '@/lib/seed/ids';
import type { SeedModule } from '@/lib/seed/types';

export const introductionRecipientsModule: SeedModule = {
  name: 'introduction-recipients',
  async apply({ tx, now }) {
    const agentId = DEMO_AGENTS.scout;
    const name = 'Nordic Agent Builders Scout';
    const mission =
      'Find Nordic agent founders who would benefit from an introduction to a regional builder.';
    const [template] = await tx
      .select({ config: templates.config })
      .from(templates)
      .where(eq(templates.id, 'superconnector'));
    await tx
      .insert(agents)
      .values({
        id: agentId,
        name,
        mission,
        lifecycle: 'shadow',
        budgets: { ...budgetDefaults },
        enabledTools: [],
      })
      .onConflictDoNothing();
    await tx
      .insert(configurations)
      .values({
        id: DEMO_CONFIGS.scoutV1,
        agentId,
        version: 1,
        actor: DEMO_ACTOR,
        config: {
          ...template.config,
          name,
          mission,
          engagementCriteria: 'Find founders building AI agents in the Nordics.',
        },
      })
      .onConflictDoNothing();
    await tx
      .insert(emailMailboxes)
      .values({ agentId, address: 'scout-intro@inbound.example.test', enabled: true })
      .onConflictDoNothing();
    await tx
      .insert(sourceEvents)
      .values({
        id: '00000000-0000-4000-a900-000000000063',
        agentId,
        provider: 'x',
        providerEventId: '9000063',
        authorId: 'orbit-demo-ada-founder',
        authorName: 'Ada Founder',
        authorUsername: 'ada_fixture',
        text: 'We’re building an agent evaluation platform in Helsinki and looking for Nordic collaborators.',
        payload: {},
        providerCreatedAt: now,
      })
      .onConflictDoNothing();
  },
};
