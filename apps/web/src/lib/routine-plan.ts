import type { AgentLimits } from '@/lib/runtime/config';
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

type Weekly = Pick<EditorialPolicy, 'weeklyMinimum' | 'weeklyMaximum'>;

/** How many posts a week were asked for, or nothing when the agent decides. */
export function weeklyText({ weeklyMinimum: least, weeklyMaximum: most }: Weekly, posts = '') {
  if (least === undefined && most === undefined) return undefined;
  if (most === undefined) return `at least ${least}${posts} a week`;
  if (!least) return `up to ${most}${posts} a week`;
  return `${least === most ? most : `${least} to ${most}`}${posts} a week`;
}

export function rhythmText({ maxPostsPerDay }: AgentLimits, policy: Weekly = {}) {
  const weekly = weeklyText(policy) ?? 'when it has something to say';
  const text = weekly[0].toUpperCase() + weekly.slice(1);
  return maxPostsPerDay ? `${text}, at most ${maxPostsPerDay} a day` : text;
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
