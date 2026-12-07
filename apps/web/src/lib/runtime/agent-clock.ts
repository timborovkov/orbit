import { configuredRoutine, X_PUBLISH_ROUTINE } from '@/lib/runtime/routines/settings';

const formatters = new Map<string, Intl.DateTimeFormat>();

export function agentTimeZone(config: unknown) {
  return configuredRoutine(config, X_PUBLISH_ROUTINE).editorialPolicy?.timezone ?? 'UTC';
}

export function agentClock(timeZone: string, now = new Date()) {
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
