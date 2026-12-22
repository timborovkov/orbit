import type { ChannelAdapter } from '@/lib/runtime/channels/types';
import {
  X_DISCOVERY_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { followingAction } from '@/lib/runtime/x/following/delivery';
import {
  parsePublication,
  X_POST_ACTION,
  X_PUBLICATION_MINIMUM_HOURS,
} from '@/lib/runtime/x/publication-input';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import {
  X_FOLLOWING_JOB,
  X_MENTIONS_JOB,
  X_OWN_REPLIES_JOB,
  X_PROVIDER,
} from '@/lib/runtime/x/types';

export const xChannel: ChannelAdapter = {
  id: X_PROVIDER,
  routines: [
    { id: 'x.following', label: 'X following', trigger: 'schedule' },
    {
      id: X_DISCOVERY_ROUTINE,
      label: 'X discovery',
      trigger: 'schedule',
    },
    {
      id: X_PUBLISH_ROUTINE,
      label: 'X publishing',
      trigger: 'schedule',
      action: X_POST_ACTION,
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
  async schedule(tx, agentId) {
    const [{ applyFollowingPins }, { scheduleXWork }] = await Promise.all([
      import('@/lib/runtime/x/following/work'),
      import('@/lib/runtime/x/work'),
    ]);
    await applyFollowingPins(tx, agentId);
    await scheduleXWork(tx, agentId);
  },
  jobs() {
    return {
      [X_FOLLOWING_JOB]: async (job, signal) =>
        (await import('@/lib/runtime/x/following/work')).syncFollowing(job, signal),
      [X_OWN_REPLIES_JOB]: async (job, signal) =>
        (await import('@/lib/runtime/x/own-replies')).processXOwnReplies(job, signal),
      [X_MENTIONS_JOB]: async (job, signal) =>
        (await import('@/lib/runtime/x/mentions')).processXMentions(job, signal),
    };
  },
};
