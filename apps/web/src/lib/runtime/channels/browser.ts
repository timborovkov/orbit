import type { ChannelAdapter } from '@/lib/runtime/channels/types';

/** Actions an agent takes from its own browser. Browsing itself is a lookup, not a channel. */
export const browserChannel: ChannelAdapter = {
  id: 'browser',
  label: 'Browser',
  // No channel runs: the browser model is chosen under the agent's default models.
  run: { mode: 'evaluate', stages: [], proposalTypes: [] },
  actions: [
    {
      type: 'browser.submit',
      label: 'Browser action',
      provider: 'browser',
      jobType: 'browser.submit',
      standalone: true,
      reviewInShadow: true,
      alwaysRequiresApproval: false,
      // A site write has no idempotency key; an interrupted click is reported, never repeated.
      requiresDispatchMarker: true,
      async validateApproval(_tx, intent) {
        const { storedPlan } = await import('@/lib/runtime/browser/submit');
        return storedPlan(intent)
          ? undefined
          : 'The edited action no longer fits this site’s limits.';
      },
      async dispatch(job, signal) {
        const { dispatchBrowserSubmit } = await import('@/lib/runtime/browser/submit');
        return dispatchBrowserSubmit(job, signal);
      },
      prepareDelivery() {
        return Promise.resolve({ error: 'Browser actions are delivered by the browser worker.' });
      },
    },
  ],
};
