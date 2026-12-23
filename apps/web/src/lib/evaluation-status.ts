const statusLabels: Record<string, string> = {
  queued: 'Waiting to start',
  running: 'Working on it',
  completed: 'Answered',
  failed: 'Did not finish',
};
export const comparisonStatusLabel = (status: string) => statusLabels[status] ?? 'Stopped early';

export const comparisonTone = (status: string) =>
  status === 'completed'
    ? 'ok'
    : status in statusLabels && status !== 'failed'
      ? 'quiet'
      : 'problem';

/** A version as people call it: its tag, or its number. */
export const versionName = (version: number | null, tag?: string | null) =>
  tag ?? (version === null ? 'A version' : `Version ${version}`);
