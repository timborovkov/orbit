import type { ChannelAdapter } from '@/lib/runtime/channels/types';
import { EMAIL_RECEIVE_JOB } from '@/lib/runtime/email/settings';
import {
  EMAIL_INTRODUCTION_ACTION,
  EMAIL_SEND_ACTION,
  EMAIL_SEND_JOB,
} from '@/lib/runtime/outbound/types';
import { EMAIL_REPLY_ROUTINE } from '@/lib/runtime/routines/settings';

export const emailChannel: ChannelAdapter = {
  id: 'email',
  routines: [
    {
      id: EMAIL_REPLY_ROUTINE,
      label: 'Email replies',
      trigger: 'inbound',
      action: EMAIL_SEND_ACTION,
    },
  ],
  label: 'Email',
  legacyOrigin: 'email',
  activity: { receivedLabel: 'Received email', sentLabel: 'Sent email reply' },
  actions: [
    {
      type: EMAIL_INTRODUCTION_ACTION,
      label: 'Email introductions',
      provider: 'resend',
      alwaysRequiresApproval: true,
      idempotencyWindowMs: 23 * 60 * 60 * 1000, // Resend retains keys for 24 hours.
      async validateApproval(tx, intent) {
        const { validateIntroductionApproval } = await import('@/lib/runtime/email/introduction');
        return validateIntroductionApproval(tx, intent);
      },
      async prepareDelivery(tx, outbound, intent) {
        const { prepareIntroductionDelivery } = await import('@/lib/runtime/email/introduction');
        return prepareIntroductionDelivery(tx, outbound, intent);
      },
    },
    {
      type: EMAIL_SEND_ACTION,
      label: 'Email replies',
      jobType: EMAIL_SEND_JOB,
      provider: 'resend',
      alwaysRequiresApproval: false,
      reviewInShadow: true,
      legacyReferences({ payload }) {
        return {
          emailMessageId:
            typeof payload.emailMessageId === 'string' ? payload.emailMessageId : null,
          threadId: typeof payload.threadId === 'string' ? payload.threadId : null,
        };
      },
      async validateApproval(tx, intent) {
        const { validateEmailApproval } = await import('@/lib/runtime/email/send');
        return validateEmailApproval(tx, intent);
      },
      async prepareDelivery(tx, outbound, intent) {
        const { prepareEmailDelivery } = await import('@/lib/runtime/email/send');
        return prepareEmailDelivery(tx, outbound, intent);
      },
    },
  ],
  jobs(workerId) {
    return {
      [EMAIL_RECEIVE_JOB]: async (job, signal) => {
        const [{ processEmailReceiveJob }, { fetchReceivedEmail }] = await Promise.all([
          import('@/lib/runtime/email/receive'),
          import('@/lib/runtime/email/provider'),
        ]);
        return processEmailReceiveJob(job, workerId, signal, (id, fetchSignal) =>
          fetchReceivedEmail(id, process.env.RESEND_API_KEY, fetchSignal),
        );
      },
    };
  },
};
