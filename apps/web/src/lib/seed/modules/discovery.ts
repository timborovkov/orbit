import { FIXTURE_X_POSTS, FIXTURE_X_REPLY_POST } from '@/lib/runtime/x/fixture';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { X_DISCOVERY_ACTOR, X_PROVIDER } from '@/lib/runtime/x/types';
import { discoveryCursors, recipientConsents, runs, sourceEvents } from '@/lib/schema';
import {
  DEMO_ACTOR,
  DEMO_AGENTS,
  DEMO_CONFIGS,
  DEMO_DISCOVERY_RUNS,
  DEMO_SOURCE_EVENTS,
} from '@/lib/seed/ids';
import type { SeedModule } from '@/lib/seed/types';

/**
 * Fixture X posts for John. His mission proposes to answer the first one.
 * Polling itself is not started by seed (no live X token required).
 */
export const discoveryModule: SeedModule = {
  name: 'discovery',
  async apply({ tx, now }) {
    const agentId = DEMO_AGENTS.john;
    const [found] = FIXTURE_X_POSTS.filter((post) => post.id === '1002');

    await tx
      .insert(discoveryCursors)
      .values({
        agentId,
        provider: X_PROVIDER,
        sinceId: '1002',
        lastPolledAt: now,
        lastStatus: 'ok',
        lastError: null,
        updatedAt: now,
      })
      .onConflictDoNothing();

    await tx
      .insert(runs)
      .values({
        id: DEMO_DISCOVERY_RUNS.johnPost1002,
        agentId,
        configurationId: DEMO_CONFIGS.johnV2,
        actor: X_DISCOVERY_ACTOR,
        origin: 'discovery',
        channel: X_PROVIDER,
        input: `X discovery post ${found.id} by @${found.authorUsername}:\n${found.text}`,
        status: 'completed',
        expiresAt: now,
        finishedAt: now,
        result: {
          error: null,
          steps: [
            {
              stage: 'evaluator',
              model: 'demo/fixture',
              inputTokens: 12,
              outputTokens: 40,
              decision: {
                relevant: true,
                priority: 0.82,
                reason: 'The author is asking about work-history tooling.',
                actions: [],
              },
            },
          ],
          actions: [],
        },
      })
      .onConflictDoNothing();

    await tx
      .insert(sourceEvents)
      .values(
        [
          { post: FIXTURE_X_REPLY_POST, id: DEMO_SOURCE_EVENTS.johnPost1001, minutesAgo: 5 },
          {
            post: found,
            id: DEMO_SOURCE_EVENTS.johnPost1002,
            minutesAgo: 20,
            runId: DEMO_DISCOVERY_RUNS.johnPost1002,
          },
        ].map(({ post, minutesAgo, ...row }) => ({
          ...row,
          agentId,
          provider: X_PROVIDER,
          providerEventId: post.id,
          payload: post.raw,
          text: post.text,
          authorId: post.authorId ?? null,
          authorUsername: post.authorUsername ?? null,
          providerCreatedAt: new Date(now.getTime() - minutesAgo * 60_000),
          ingestedAt: now,
        })),
      )
      .onConflictDoNothing();

    await tx
      .insert(recipientConsents)
      .values({
        agentId,
        recipient: `x:${FIXTURE_X_REPLY_POST.authorId}`,
        scope: X_REPLY_ACTION,
        granted: true,
        actor: DEMO_ACTOR,
        evidence: 'The fixture author requests a response in post 1001.',
      })
      .onConflictDoNothing();
  },
};
