const statusLabels: Record<string, string> = {
  queued: 'Waiting to start',
  running: 'Working on it',
  completed: 'Done',
  failed: 'Failed',
};
export const comparisonStatusLabel = (status: string) => statusLabels[status] ?? 'Stopped early';
