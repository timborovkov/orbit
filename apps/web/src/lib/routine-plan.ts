import type { AgentLimits } from '@/lib/runtime/config';
import { type Cadence, nextOccurrence } from '@/lib/runtime/schedules/cadence';
import type { EditorialPolicy } from '@/lib/runtime/x/editorial-policy';

export function waitText(seconds: number) {
  if (seconds === 0) return 'Right away';
  const [count, unit] =
    seconds % 3600 === 0
      ? [seconds / 3600, 'hour']
      : seconds % 60 === 0
        ? [seconds / 60, 'minute']
        : [seconds, 'second'];
  return `After ${count} ${unit}${count === 1 ? '' : 's'}`;
}

export function rhythmText(
  { maxPostsPerDay }: AgentLimits,
  policy?: Pick<EditorialPolicy, 'weeklyMinimum' | 'weeklyMaximum'>,
) {
  const { weeklyMinimum: least, weeklyMaximum: most } = policy ?? {};
  const weekly = !policy
    ? 'When it has something to say'
    : least === most
      ? `${most} a week`
      : `${least} to ${most} a week`;
  return maxPostsPerDay ? `${weekly}, at most ${maxPostsPerDay} a day` : weekly;
}

/** When a reminder comes back after its next time. Only the first is certain. */
export function laterTimes(next: Date, cadence: Cadence | null, timeZone: string, until: Date) {
  const later: Date[] = [];
  let at = next;
  while (cadence && later.length < 40) {
    at = nextOccurrence(cadence, at, timeZone);
    if (at >= until) break;
    later.push(at);
  }
  return later;
}

/** What became of one thing the agent looked at. */
export type Outcome =
  | 'sent'
  | 'sending'
  | 'review'
  | 'drafted'
  | 'rejected'
  | 'skipped'
  | 'failed'
  | 'working'
  | 'waiting';

export const outcomeLabels: Record<Outcome, string> = {
  sent: 'Sent',
  sending: 'Sending',
  review: 'Waiting for you',
  drafted: 'Drafted',
  rejected: 'You said no',
  skipped: 'Left alone',
  failed: 'Failed',
  working: 'Working on it',
  waiting: 'Not picked up yet',
};
