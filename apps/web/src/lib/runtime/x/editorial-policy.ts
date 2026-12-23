import { z } from 'zod';

import { timeWindow } from '@/lib/runtime/time-zone';
import { richFormats } from '@/lib/runtime/x/publication-input';

/** What an administrator wants posted. The agent reads it; what must hold is in `limits`. */
export const editorialPolicy = z
  .object({
    formats: z.array(z.enum(richFormats)).optional(),
    providerTrends: z.boolean().optional(),
    topics: z.string().max(2000),
    formatMix: z.string().max(1000),
    preferred: timeWindow.optional(),
    weeklyMinimum: z.number().int().min(0).max(168).optional(),
    weeklyMaximum: z.number().int().min(1).max(168).optional(),
  })
  .refine(({ weeklyMinimum = 0, weeklyMaximum = 168 }) => weeklyMinimum <= weeklyMaximum);
export type EditorialPolicy = z.infer<typeof editorialPolicy>;
