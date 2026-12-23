import { Moment } from '@/app/moment';
import type { LifecycleState } from '@/lib/lifecycle';

export interface AgentWork {
  status: string;
  wakeAt: Date | null;
  wakeReason: string | null;
}

const lowerFirst = (text: string) =>
  /^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;

/** What the agent is doing at this moment, or when it looks at its work again and why. */
export function AgentNow({
  lifecycle,
  work,
}: {
  lifecycle: LifecycleState;
  work: AgentWork | null;
}) {
  if (lifecycle === 'paused') return 'Does nothing until you resume it';
  if (lifecycle === 'stopped') return 'Stopped. Its waiting work was cancelled';
  if (!work) return 'Has not started yet';
  if (work.status === 'awake') return 'Working right now';
  if (!work.wakeAt) return 'Waiting until something arrives';
  return (
    <>
      Continues <Moment at={work.wakeAt.toISOString()} as="due" />
      {work.wakeReason && `: ${lowerFirst(work.wakeReason)}`}
    </>
  );
}
