import { z } from 'zod';

export const lifecycleStates = ['shadow', 'live', 'paused', 'stopped'] as const;
export type LifecycleState = (typeof lifecycleStates)[number];

export const lifecycleSchema = z.enum(lifecycleStates);

export const lifecycleLabels: Record<LifecycleState, string> = {
  shadow: 'Practice',
  paused: 'Paused',
  live: 'Live',
  stopped: 'Stopped',
};

export const lifecycleDescriptions: Record<LifecycleState, string> = {
  shadow:
    'Reads, decides and drafts as it would for real, but nothing leaves Orbit. New agents start here.',
  live: 'Does its job for real. It can send through the channels you allowed, and still asks first where you said so.',
  paused: 'Does nothing and sends nothing. It continues where it was when you resume it.',
  stopped: 'Waiting work is cancelled and nothing is sent until you turn it back on.',
};

/** A paused or stopped agent starts nothing, not even a test. */
export function canStartSession(lifecycle: LifecycleState): boolean {
  return lifecycle !== 'stopped' && lifecycle !== 'paused';
}

/** Background/event jobs require an active lifecycle that is not paused or stopped. */
export function canAcceptBackgroundWork(lifecycle: LifecycleState): boolean {
  return lifecycle === 'shadow' || lifecycle === 'live';
}

/** External write dispatch requires Live; adapters and approvals still gate at the policy layer. */
export function externalWritesPermitted(lifecycle: LifecycleState): boolean {
  return lifecycle === 'live';
}

export function shouldCancelPendingJobs(
  lifecycle: LifecycleState,
): lifecycle is 'paused' | 'stopped' {
  return lifecycle === 'stopped' || lifecycle === 'paused';
}
