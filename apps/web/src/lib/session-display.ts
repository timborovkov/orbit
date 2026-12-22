import type { SessionView } from '@/lib/server/session-queries';

export const logEntryId = (seq: number) => `log-${seq}`;

/** Opens the page of an agent's log that holds this entry, with what came right after it. */
const logEntryQuery = (seq: number) => `?tab=log&logBefore=${seq + 8}#${logEntryId(seq)}`;

/** Where in an agent's Activity to see the work a request came from. */
export function originQuery({
  runId,
  logEntry,
}: {
  runId: string | null;
  logEntry?: number | null;
}) {
  if (runId) return `?run=${runId}#run-${runId}`;
  return logEntry ? logEntryQuery(logEntry) : null;
}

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
