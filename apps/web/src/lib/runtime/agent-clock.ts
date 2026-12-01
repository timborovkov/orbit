import { configuredRoutine, X_PUBLISH_ROUTINE } from '@/lib/runtime/routines/settings';

export function agentClock(config: unknown, now = new Date()) {
  const timeZone = configuredRoutine(config, X_PUBLISH_ROUTINE).editorialPolicy?.timezone ?? 'UTC';
  const localTime = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    dateStyle: 'full',
    timeStyle: 'long',
  }).format(now);
  return `Current date and time in ${timeZone}: ${localTime}.`;
}
