import { z } from 'zod';

export const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const timeWindow = z
  .object({ start: timeOfDay, end: timeOfDay })
  .refine((window) => window.start !== window.end);
export type TimeWindow = z.infer<typeof timeWindow>;

export const timeZoneName = z
  .string()
  .max(100)
  .refine((zone) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone });
      return true;
    } catch {
      return false;
    }
  });

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string) {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('sv-SE', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, format);
  }
  return format;
}

/** What a clock on the wall shows: `day` as 2026-05-31 and `time` as 09:30. */
export function localClock(at: Date, timeZone: string) {
  const [day, clock] = formatter(timeZone).format(at).split(' ');
  return { day, time: clock.slice(0, 5) };
}

/** Milliseconds the zone is ahead of UTC at this moment. */
function offset(at: number, timeZone: string) {
  const whole = Math.floor(at / 1000) * 1000;
  return Date.parse(`${formatter(timeZone).format(whole).replace(' ', 'T')}Z`) - whole;
}

/**
 * The moment a wall clock shows this day and time. A time skipped when clocks go forward becomes
 * the same distance after the change; one that happens twice means the first.
 */
export function fromLocal(day: string, clock: string, timeZone: string) {
  const wall = Date.parse(`${day}T${clock}:00Z`);
  const candidates = [offset(wall - 86_400_000, timeZone), offset(wall + 86_400_000, timeZone)].map(
    (ahead) => wall - ahead,
  );
  const exact = candidates
    .filter((at) => at + offset(at, timeZone) === wall)
    .toSorted((a, b) => a - b);
  return new Date(exact[0] ?? candidates[0]);
}

export function addDays(day: string, days: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** When the window that holds this moment ends, or nothing outside it. */
export function windowEnd(at: Date, window: TimeWindow, timeZone: string) {
  const now = localClock(at, timeZone);
  const overnight = window.start > window.end;
  const inside = overnight
    ? now.time >= window.start || now.time < window.end
    : now.time >= window.start && now.time < window.end;
  if (!inside) return;
  const end = fromLocal(
    overnight && now.time >= window.start ? addDays(now.day, 1) : now.day,
    window.end,
    timeZone,
  );
  // An hour that clocks repeat shows times inside the window again after it has ended.
  return end > at ? end : undefined;
}
