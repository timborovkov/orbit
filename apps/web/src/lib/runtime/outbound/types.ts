export const EMAIL_SEND_ACTION = 'email.send';
export const EMAIL_INTRODUCTION_ACTION = 'email.introduction';
export const EMAIL_SEND_JOB = 'email.send';
export const CHANNEL_OUTBOUND_JOB = 'channel.outbound';

/** Answers to people go before other background work. */
export const inboundJobPriority = 10;

/** Advisory lock: dispatch holds it shared through a send, changing the global pause alone. */
export const OUTBOUND_PAUSE_LOCK = 712606;

export type OutboundActionStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'blocked';
