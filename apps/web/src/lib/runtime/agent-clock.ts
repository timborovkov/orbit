import { configuredRoutine, X_PUBLISH_ROUTINE } from '@/lib/runtime/routines/settings';

const formatters = new Map<string, Intl.DateTimeFormat>();

export function agentClock(config: unknown, now = new Date()) {
  const timeZone = configuredRoutine(config, X_PUBLISH_ROUTINE).editorialPolicy?.timezone ?? 'UTC';
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      dateStyle: 'full',
      timeStyle: 'long',
    });
    formatters.set(timeZone, formatter);
  }
  return `Current date and time in ${timeZone}: ${formatter.format(now)}.`;
}
