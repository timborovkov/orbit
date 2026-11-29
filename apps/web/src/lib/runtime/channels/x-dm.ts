import type { ChannelAdapter } from '@/lib/runtime/channels/types';
import { X_DM_ROUTINE } from '@/lib/runtime/routines/settings';
import { DM_ACTION, DM_EVALUATE, DM_POLL } from '@/lib/runtime/x/dm/input';

export const xDmChannel: ChannelAdapter = {
  id: 'x_dm',
  routines: [
    {
      id: X_DM_ROUTINE,
      label: 'X DMs',
      trigger: 'inbound',
      action: DM_ACTION,
      sourceField: 'messageId',
    },
  ],
  label: 'X DMs',
  run: {
    mode: 'evaluate',
    stages: ['main'],
    selectProposalTypes: (_, grants) => grants.filter((id) => id === DM_ACTION),
  },
  actions: [
    {
      type: DM_ACTION,
      label: 'X DM reply',
      provider: 'x-api',
      standalone: true,
      reviewInShadow: true,
      alwaysRequiresApproval: false,
      requiresDispatchMarker: true,
      async refreshCredentials(tx, outbound) {
        const { refreshXOutboundCredential } = await import('@/lib/runtime/x/oauth');
        return refreshXOutboundCredential(tx, outbound);
      },
      async validateApproval(tx, intent) {
        const { validateDmApproval } = await import('@/lib/runtime/x/dm/delivery');
        return validateDmApproval(tx, intent);
      },
      async prepareDelivery(tx, outbound, intent) {
        const { prepareDmDelivery } = await import('@/lib/runtime/x/dm/delivery');
        return prepareDmDelivery(tx, outbound, intent);
      },
    },
  ],
  jobs() {
    return {
      [DM_POLL]: async (job, signal) =>
        (await import('@/lib/runtime/x/dm/poll')).processDmPoll(job, signal),
      [DM_EVALUATE]: async (job, signal) =>
        (await import('@/lib/runtime/x/dm/evaluate')).processDmEvaluation(job, signal),
    };
  },
};
