import { configurationProposals } from '@/lib/schema';
import { demoTime } from '@/lib/seed/clock';
import { seedConversation } from '@/lib/seed/conversation';
import { DEMO_AGENTS, DEMO_CONFIGS, DEMO_RUNS } from '@/lib/seed/ids';
import type { SeedModule } from '@/lib/seed/types';

const sessionId = '00000000-0000-4000-a200-0000000000ac';

export const adminChatModule: SeedModule = {
  name: 'admin-chat',
  async apply({ tx, now }) {
    const actor =
      process.env.AUTH_DISABLED === 'true'
        ? process.env.AUTH_LOCAL_ADMIN_EMAIL
        : process.env.ORBIT_ADMIN_EMAIL;
    if (!actor) return;
    await seedConversation(
      tx,
      {
        id: sessionId,
        agentId: DEMO_AGENTS.john,
        configurationId: DEMO_CONFIGS.johnV2,
        kind: 'admin_chat',
        status: 'sleeping',
        objective: '',
        actor,
        createdAt: demoTime(now, -60 * 60 * 1000),
      },
      {
        key: 'orbit-demo:question',
        source: 'administrator',
        type: 'message',
        body: `Why was the demo request in run ${DEMO_RUNS.johnSucceeded} relevant?`,
      },
      'The team said they were evaluating agent control centres and asked for a demo that week. Those were concrete signs of buying intent. To focus on these requests, I suggest giving explicit demo requests priority under Who to respond to.',
    );
    await tx
      .insert(configurationProposals)
      .values({
        sessionId,
        seq: 2,
        callKey: 'orbit-demo:proposal',
        baseConfigurationId: DEMO_CONFIGS.johnV2,
        changes: [
          {
            field: 'engagementCriteria',
            value:
              'Prioritize explicit demo requests from teams evaluating agent control centres. Ask about their timeline before proposing a walkthrough.',
          },
        ],
      })
      .onConflictDoNothing();
  },
};
