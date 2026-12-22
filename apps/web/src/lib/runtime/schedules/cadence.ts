import { z } from 'zod';

import { addDays, fromLocal, localClock, timeOfDay } from '@/lib/runtime/time-zone';

export type ScheduleOwner = 'administrator' | 'agent';

/** Once an hour at most. Whatever is more urgent arrives as an event. */
export const cadenceSchema = z.discriminatedUnion('every', [
  z.object({ every: z.literal('hours'), hours: z.int().min(1).max(168) }),
  z.object({ every: z.literal('day'), time: timeOfDay }),
  z.object({
    every: z.literal('week'),
    /** Monday is 1 and Sunday is 7. */
    days: z
      .array(z.int().min(1).max(7))
      .min(1)
      .transform((days) => [...new Set(days)].toSorted((a, b) => a - b)),
    time: timeOfDay,
  }),
  z.object({
    every: z.literal('month'),
    /** A shorter month uses its last day. */
    day: z.int().min(1).max(31),
    time: timeOfDay,
  }),
]);
export type Cadence = z.infer<typeof cadenceSchema>;

export const scheduleText = z.string().trim().min(1).max(4000);

const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;

function onDay(cadence: Exclude<Cadence, { every: 'hours' }>, day: string) {
  if (cadence.every === 'day') return true;
  if (cadence.every === 'week') return cadence.days.includes(weekday(day));
  const [year, month, date] = day.split('-').map(Number);
  return date === Math.min(cadence.day, new Date(Date.UTC(year, month, 0)).getUTCDate());
}

/** The first time after `after`. An interval keeps counting from `anchor`, its last due time. */
export function nextOccurrence(cadence: Cadence, after: Date, timeZone: string, anchor = after) {
  if (cadence.every === 'hours') {
    const step = cadence.hours * 3_600_000;
    const passed = Math.max(0, Math.floor((after.getTime() - anchor.getTime()) / step));
    return new Date(anchor.getTime() + (passed + 1) * step);
  }
  let day = localClock(after, timeZone).day;
  for (;;) {
    if (onDay(cadence, day)) {
      const at = fromLocal(day, cadence.time, timeZone);
      if (at > after) return at;
    }
    day = addDays(day, 1);
  }
}

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function cadenceText(cadence: Cadence | null) {
  if (!cadence) return 'Once';
  if (cadence.every === 'hours') {
    if (cadence.hours % 24 === 0)
      return cadence.hours === 24 ? 'Every 24 hours' : `Every ${cadence.hours / 24} days`;
    return cadence.hours === 1 ? 'Every hour' : `Every ${cadence.hours} hours`;
  }
  if (cadence.every === 'day') return `Every day at ${cadence.time}`;
  if (cadence.every === 'month') return `Every month on day ${cadence.day} at ${cadence.time}`;
  const days = cadence.days.map((day) => weekdays[day - 1]);
  const names =
    days.length === 7
      ? 'day'
      : days.length === 1
        ? days[0]
        : `${days.slice(0, -1).join(', ')} and ${days.at(-1)}`;
  return `Every ${names} at ${cadence.time}`;
}
