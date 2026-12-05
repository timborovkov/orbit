import { xReplyReviews } from '@/lib/schema';
import { DEMO_AGENTS, DEMO_DISCOVERY_RUNS, DEMO_SOURCE_EVENTS } from '@/lib/seed/ids';
import type { SeedModule } from '@/lib/seed/types';

export const xReplyReviewsModule: SeedModule = {
  name: 'x-reply-reviews',
  async apply({ tx, now }) {
    await tx
      .insert(xReplyReviews)
      .values({
        agentId: DEMO_AGENTS.john,
        runId: DEMO_DISCOVERY_RUNS.johnPost1002,
        sourceEventId: DEMO_SOURCE_EVENTS.johnPost1002,
        postId: '1002',
        originKey: 'orbit-demo-seed:reply-review',
        originalDraft:
          'A short delivery note alongside each change makes the history useful during handoffs.',
        rationale: 'Share a practical suggestion about keeping a useful work history.',
        createdAt: now,
      })
      .onConflictDoNothing();
  },
};
