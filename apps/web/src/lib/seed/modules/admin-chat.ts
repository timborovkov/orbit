import { runs } from '@/lib/schema';
import { demoTime } from '@/lib/seed/clock';
import { DEMO_AGENTS, DEMO_CONFIGS, DEMO_RUNS } from '@/lib/seed/ids';
import type { SeedModule } from '@/lib/seed/types';

export const adminChatModule: SeedModule = {
  name: 'admin-chat',
  async apply({ tx, now }) {
    const actor =
      process.env.AUTH_DISABLED === 'true'
        ? process.env.AUTH_LOCAL_ADMIN_EMAIL
        : process.env.ORBIT_ADMIN_EMAIL;
    if (!actor) return;
    const at = demoTime(now, -60 * 60 * 1000);
    await tx
      .insert(runs)
      .values({
        id: '00000000-0000-4000-a200-0000000000ac',
        agentId: DEMO_AGENTS.john,
        actor,
        configurationId: DEMO_CONFIGS.johnV2,
        origin: 'admin_chat',
        status: 'completed',
        input: `Why was the demo request in run ${DEMO_RUNS.johnSucceeded} relevant?`,
        createdAt: at,
        finishedAt: at,
        expiresAt: at,
        result: {
          steps: [
            {
              stage: 'main',
              model: 'demo',
              inputTokens: 0,
              outputTokens: 0,
              decision: {
                relevant: true,
                priority: 1,
                actions: [],
                reason: 'Explained the recorded decision.',
                answer:
                  'The team said they were evaluating agent control centres and asked for a demo that week. Those were concrete signs of buying intent. To focus on these requests, I suggest giving explicit demo requests priority under Who to respond to.',
                citations: [],
                configChanges: [
                  {
                    field: 'engagementCriteria',
                    value:
                      'Prioritize explicit demo requests from teams evaluating agent control centres. Ask about their timeline before proposing a walkthrough.',
                  },
                ],
              },
            },
          ],
          actions: [],
          error: null,
        },
      })
      .onConflictDoNothing();
  },
};
