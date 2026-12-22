import type { LifecycleState } from '@/lib/lifecycle';

export type SetupStepId = 'model' | 'brief' | 'channel' | 'try' | 'live';

export const setupStepTitles: Record<SetupStepId, string> = {
  model: 'Connect an AI model',
  brief: 'Write its brief',
  channel: 'Choose where it works',
  try: 'Try it out',
  live: 'Go live',
};

/** What an agent still needs before it can work, in the order an administrator does it. */
export function agentSetup({
  hasModelKey,
  mission,
  instructions,
  hasChannel,
  liveBlocker,
  lifecycle,
}: {
  hasModelKey: boolean;
  mission: string;
  instructions: string;
  hasChannel: boolean;
  /** Why the running version cannot go live yet, or null when it can. */
  liveBlocker: string | null;
  lifecycle: LifecycleState;
}) {
  const live = lifecycle === 'live';
  const steps: { id: SetupStepId; done: boolean }[] = [
    { id: 'model', done: hasModelKey },
    { id: 'brief', done: Boolean(mission.trim() && instructions.trim()) },
    { id: 'channel', done: hasChannel },
    { id: 'try', done: live || !liveBlocker },
    { id: 'live', done: live },
  ];
  return {
    steps,
    done: steps.filter((step) => step.done).length,
    next: steps.find((step) => !step.done)?.id,
    /** Everything but the decision to go live is in place. */
    ready: steps.every((step) => step.done || step.id === 'live'),
  };
}
export type AgentSetup = ReturnType<typeof agentSetup>;
