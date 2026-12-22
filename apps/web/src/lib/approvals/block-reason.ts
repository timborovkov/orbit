import { INTRODUCTION_REVIEW } from '@/lib/runtime/introductions/types';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';

export const sendingOff = 'Sending is off for every agent. Resume it before you approve.';

/** Human-readable reason approve is blocked before the request is sent. */
export function approvalBlockReason(input: {
  lifecycle: string;
  globalPaused: boolean;
  /** Introduction reviews skip the outbound gateway; do not block on pause. */
  actionType?: string;
}): string | null {
  // INTRODUCTION_REVIEW only records disclosure/consent — no outbound send.
  if (input.actionType === INTRODUCTION_REVIEW) return null;
  if (input.lifecycle === 'paused') {
    return 'This agent is paused. Resume it before you approve.';
  }
  if (input.lifecycle === 'stopped') {
    return 'This agent is stopped. Turn it back on before you approve.';
  }
  if (input.lifecycle === 'shadow' && input.actionType === EMAIL_INTRODUCTION_ACTION) {
    return 'This agent is in practice. Go live before you approve this introduction.';
  }
  if (input.globalPaused) {
    return sendingOff;
  }
  return null;
}

/** Clarify gateway deny strings shown after a failed approve. */
export function clarifyApprovalError(message: string): string {
  if (message.startsWith('Agent is paused')) {
    return 'This agent is paused. Resume it before you approve.';
  }
  if (message.startsWith('Global outbound pause is enabled')) {
    return sendingOff;
  }
  if (message.startsWith('Agent is stopped')) {
    return 'This agent is stopped. Turn it back on before you approve.';
  }
  return message;
}
