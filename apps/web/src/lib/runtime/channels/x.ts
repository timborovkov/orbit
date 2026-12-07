import type { ChannelAdapter } from '@/lib/runtime/channels/types';
import {
  X_DISCOVERY_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { xEvaluateActionTypes } from '@/lib/runtime/x/evaluate-actions';
import { followingAction } from '@/lib/runtime/x/following/delivery';
import {
  parsePublication,
  X_POST_ACTION,
  X_PUBLICATION_MINIMUM_HOURS,
} from '@/lib/runtime/x/publication-input';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import {
  X_DISCOVERY_POLL_INTERVAL_MS,
  X_DISCOVERY_POLL_JOB,
  X_ENGAGEMENT_JOB,
  X_MENTIONS_JOB,
  X_OWN_REPLIES_JOB,
  X_PROVIDER,
  X_PUBLICATION_JOB,
} from '@/lib/runtime/x/types';

export const xChannel: ChannelAdapter = {
  id: X_PROVIDER,
  routines: [
    { id: 'x.following', label: 'X following', trigger: 'schedule' },
    {
      id: X_DISCOVERY_ROUTINE,
      label: 'X discovery',
      trigger: 'schedule',
      intervalMinutesDefault: X_DISCOVERY_POLL_INTERVAL_MS / 60_000,
    },
    {
      id: X_PUBLISH_ROUTINE,
      label: 'X publishing',
      trigger: 'schedule',
      action: X_POST_ACTION,
      async scheduleOpportunity(...args) {
        const { scheduleXPublicationOpportunity } = await import('@/lib/runtime/x/work');
        return scheduleXPublicationOpportunity(...args);
      },
    },
    {
      id: X_REPLY_ROUTINE,
      label: 'X public replies and mentions',
      trigger: 'inbound',
      action: X_REPLY_ACTION,
      eventKinds: ['mention', 'own-post-reply', 'own-post-quote'],
    },
  ],
  label: 'X',
  legacyOrigin: 'discovery',
  activity: {
    receivedLabel: 'X post',
    externalHref: (id) => (/^\d+$/.test(id) ? `https://x.com/i/web/status/${id}` : null),
  },
  run: {
    mode: 'evaluate',
    stages: ['evaluator', 'main'],
    modelLabel: 'Public X',
    allowContentCapture: true,
    selectProposalTypes: xEvaluateActionTypes,
  },
  publication: {
    actionType: X_POST_ACTION,
    minimumIntervalHours: X_PUBLICATION_MINIMUM_HOURS,
    async readMetrics(...args) {
      const { readXPublicationMetrics } = await import('@/lib/runtime/x/metrics');
      return readXPublicationMetrics(...args);
    },
    validateDraft: (draft) => Boolean(parsePublication(draft, true)),
    instruction: 'Write at most 280 characters. Use plain text without @mentions.',
  },
  actions: [
    followingAction('x.follow'),
    followingAction('x.unfollow'),
    {
      type: X_POST_ACTION,
      label: 'X post',
      activity: { providerIdLabel: 'Post ID', externalLabel: 'View published post on X' },
      provider: 'x-api',
      alwaysRequiresApproval: false,
      reviewInShadow: true,
      requiresDispatchMarker: true,
      async refreshCredentials(tx, outbound) {
        const { refreshXOutboundCredential } = await import('@/lib/runtime/x/oauth');
        await refreshXOutboundCredential(tx, outbound);
      },
      async validateApproval(tx, intent) {
        const { validateXPublication } = await import('@/lib/runtime/x/publication');
        return validateXPublication(tx, intent);
      },
      async prepareDelivery(tx, outbound, intent) {
        const { prepareXPublication } = await import('@/lib/runtime/x/publication');
        return prepareXPublication(tx, outbound, intent);
      },
    },
    {
      type: X_REPLY_ACTION,
      label: 'X reply',
      activity: {
        providerIdLabel: 'Reply ID',
        externalLabel: 'View sent reply on X',
        fixtureProvider: 'x-fixture',
      },
      provider: 'x-api',
      alwaysRequiresApproval: false,
      reviewInShadow: true,
      requiresDispatchMarker: true,
      async refreshCredentials(tx, outbound) {
        const { refreshXOutboundCredential } = await import('@/lib/runtime/x/oauth');
        await refreshXOutboundCredential(tx, outbound);
      },
      consentScope: X_REPLY_ACTION,
      async validateApproval(tx, intent) {
        const { validateXReplyApproval } = await import('@/lib/runtime/x/reply');
        return validateXReplyApproval(tx, intent);
      },
      async prepareDelivery(tx, outbound, intent) {
        const { prepareXReplyDelivery } = await import('@/lib/runtime/x/reply');
        return prepareXReplyDelivery(tx, outbound, intent);
      },
    },
  ],
  async schedule(tx, agentId, config) {
    const { scheduleXWork } = await import('@/lib/runtime/x/work');
    if (config.routines?.['x.following']?.enabled)
      await (await import('@/lib/runtime/x/following/work')).scheduleFollowing(tx, agentId);
    await scheduleXWork(tx, agentId);
    const { discoveryQueries } = await import('@/lib/runtime/config');
    if (!discoveryQueries(config).length || config.xDiscoveryPaused) return;
    const { ensureDiscoveryPollJob } = await import('@/lib/runtime/x/poll');
    await ensureDiscoveryPollJob(agentId, tx);
  },
  jobs() {
    return {
      [X_ENGAGEMENT_JOB]: async (job, signal) => {
        const { processXEngagement } = await import('@/lib/runtime/x/engagement');
        return processXEngagement(job, signal);
      },
      'x.followers.discover': async (...args) =>
        (await import('@/lib/runtime/x/following/work')).processFollowing(...args),
      'x.following.review': async (...args) =>
        (await import('@/lib/runtime/x/following/work')).processFollowing(...args),
      [X_OWN_REPLIES_JOB]: async (job, signal) => {
        const { processXOwnReplies } = await import('@/lib/runtime/x/own-replies');
        return processXOwnReplies(job, signal);
      },
      [X_MENTIONS_JOB]: async (job, signal) => {
        const { processXMentions } = await import('@/lib/runtime/x/work');
        return processXMentions(job, signal);
      },
      [X_PUBLICATION_JOB]: async (job) => {
        const { processXPublication } = await import('@/lib/runtime/x/work');
        return processXPublication(job);
      },
      [X_DISCOVERY_POLL_JOB]: async (job, signal) => {
        const [{ processDiscoveryPoll }, { createXSearchAdapter }, { resolveXBearerToken }] =
          await Promise.all([
            import('@/lib/runtime/x/poll'),
            import('@/lib/runtime/x/adapter'),
            import('@/lib/runtime/x/settings'),
          ]);
        const result = await processDiscoveryPoll(job, signal, {
          adapter: createXSearchAdapter(resolveXBearerToken()),
          jobId: job.id,
        });
        if (result.deferUntil) return { deferUntil: result.deferUntil };
      },
    };
  },
};
