import type { SessionView } from '@/lib/server/session-queries';

const statusLabels: Record<SessionView['status'], string> = {
  awake: 'Working on it',
  sleeping: 'Waiting',
  ended: 'Ended',
  failed: 'Failed',
};
export const sessionStatusLabel = (status: SessionView['status']) => statusLabels[status];

/** AI spending in dollars. One try can cost a fraction of a cent. */
export function sessionCost(spendMicros: number) {
  const dollars = spendMicros / 1_000_000;
  return `$${dollars.toFixed(dollars > 0 && dollars < 0.01 ? 4 : 2)}`;
}
