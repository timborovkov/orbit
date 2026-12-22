const labels: Record<string, string> = {
  queued: 'Waiting to start',
  running: 'Working on it',
  awaiting_approval: 'Waiting for you',
  completed: 'Done',
  deferred: 'Postponed',
  failed: 'Failed',
  interrupted: 'Stopped early',
};

/** What an administrator reads for a piece of work's state, the same everywhere. */
export function runStatusLabel(status: string) {
  return labels[status] ?? status;
}

/** A post found by searching carries a machine heading. People only need the post. */
export function runTitle(input: string) {
  return input.replace(/^X discovery post \S+ by \S+:\s*/, '');
}
