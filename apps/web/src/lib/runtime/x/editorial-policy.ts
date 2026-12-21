import { z } from 'zod';

import { richFormats } from '@/lib/runtime/x/publication-input';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const window = z.object({ start: time, end: time }).refine((w) => w.start !== w.end);
export const editorialPolicy = z
  .object({
    formats: z.array(z.enum(richFormats)).optional(),
    providerTrends: z.boolean().optional(),
    timezone: z
      .string()
      .max(100)
      .refine((zone) => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: zone });
          return true;
        } catch {
          return false;
        }
      }),
    topics: z.string().max(2000),
    formatMix: z.string().max(1000),
    preferred: window.optional(),
    quiet: window.optional(),
    weeklyMinimum: z.number().int().min(0).max(168),
    weeklyMaximum: z.number().int().min(1).max(168),
    dailyLimit: z.number().int().min(1).max(24),
    spacingHours: z.number().min(0).max(168),
  })
  .refine((p) => p.weeklyMinimum <= p.weeklyMaximum);
export type EditorialPolicy = z.infer<typeof editorialPolicy>;

export function editorialRestriction(policy: EditorialPolicy, recent: Date[], now: Date) {
  const clock = new Intl.DateTimeFormat('sv-SE', {
    timeZone: policy.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const local = clock.format(now);
  const hour = local.slice(-5);
  const quiet = policy.quiet;
  if (
    quiet &&
    (quiet.start < quiet.end
      ? hour >= quiet.start && hour < quiet.end
      : hour >= quiet.start || hour < quiet.end)
  )
    return 'The account is in quiet hours.';
  if (recent.some((at) => now.getTime() - at.getTime() < policy.spacingHours * 3600000))
    return 'Minimum spacing between publications has not elapsed.';
  if (
    recent.filter((at) => clock.format(at).slice(0, 10) === local.slice(0, 10)).length >=
    policy.dailyLimit
  )
    return 'The account has reached its daily publishing limit.';
}

export function nextEditorialOpportunity(policy: EditorialPolicy, now: Date, random = Math.random) {
  const weekly = Math.max(1, (policy.weeklyMinimum + policy.weeklyMaximum) / 2);
  const hours = Math.max(policy.spacingHours, (168 / weekly) * (0.75 + random() / 2));
  const first = now.getTime() + hours * 3600000;
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: policy.timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const inside = (hour: string, range: { start: string; end: string }) =>
    range.start < range.end
      ? hour >= range.start && hour < range.end
      : hour >= range.start || hour < range.end;
  let fallback: Date | undefined;
  for (let minutes = 0; minutes <= 48 * 60; minutes++) {
    const candidate = new Date(first + minutes * 60000);
    const hour = clock.format(candidate);
    if (policy.quiet && inside(hour, policy.quiet)) continue;
    fallback ??= candidate;
    if (!policy.preferred || inside(hour, policy.preferred)) return candidate;
  }
  return fallback ?? new Date(first);
}
