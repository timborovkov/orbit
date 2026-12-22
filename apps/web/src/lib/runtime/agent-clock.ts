import type { StoredAgentConfig } from '@/lib/runtime/config';

const formatters = new Map<string, Intl.DateTimeFormat>();

export function agentTimeZone(config: Pick<StoredAgentConfig, 'timeZone'>) {
  return config.timeZone ?? 'UTC';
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
