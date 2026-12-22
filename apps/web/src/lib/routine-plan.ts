import type { RoutineSetting } from '@/lib/runtime/routines/settings';
import { type EditorialPolicy, nextEditorialOpportunity } from '@/lib/runtime/x/editorial-policy';

const hour = 3600_000;

function amount(count: number, unit: string) {
  return count === 1 ? `Every ${unit}` : `Every ${count} ${unit}s`;
}

export function everyMinutes(minutes: number) {
  if (minutes >= 1440 && minutes % 1440 === 0) return amount(minutes / 1440, 'day');
  return minutes >= 60 && minutes % 60 === 0
    ? amount(minutes / 60, 'hour')
    : amount(minutes, 'minute');
}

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

export type PostingRhythm = 'interval' | 'weekly' | 'none';

/** What decides when the next post comes. A fixed interval wins over a weekly plan. */
export function postingRhythm(
  intervalHours: number | null | undefined,
  policy?: EditorialPolicy,
): PostingRhythm {
  if (intervalHours) return 'interval';
  return policy ? 'weekly' : 'none';
}

export function rhythmText(intervalHours: number | null | undefined, policy?: EditorialPolicy) {
  if (intervalHours) return everyMinutes(intervalHours * 60);
  if (!policy) return 'Only when it planned something itself';
  const { weeklyMinimum: least, weeklyMaximum: most } = policy;
  return least === most ? `${most} a week` : `${least} to ${most} a week`;
}

/** The recurring times that follow a known one. Only the first is certain. */
export function laterPosts(
  next: Date,
  { intervalHours, editorialPolicy }: Pick<RoutineSetting, 'intervalHours' | 'editorialPolicy'>,
  until: Date,
) {
  const later: Date[] = [];
  let at = next;
  while (later.length < 40) {
    at = followingPost(at, { intervalHours, editorialPolicy }) ?? until;
    if (at >= until) break;
    later.push(at);
  }
  return later;
}

/** The time after `at` that the rhythm would pick, without its random spread. */
export function followingPost(
  at: Date,
  { intervalHours, editorialPolicy }: Pick<RoutineSetting, 'intervalHours' | 'editorialPolicy'>,
) {
  if (intervalHours) return new Date(at.getTime() + intervalHours * hour);
  if (editorialPolicy) return nextEditorialOpportunity(editorialPolicy, at, () => 0.5);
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
