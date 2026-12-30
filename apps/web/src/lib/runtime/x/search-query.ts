import { z } from 'zod';

export const xSearchQuerySchema = z.object({
  query: z.string().trim().min(1).max(512),
  maxAgeHours: z.number().min(0.25).max(168).optional(),
  postType: z.enum(['original', 'reply', 'both']).default('both'),
});
export type XSearchQuery = z.infer<typeof xSearchQuerySchema>;

export function configuredXQueries(config: {
  xSearchQueries?: string[];
  xSearchQuery?: string;
  xSearchQuerySettings?: XSearchQuery[];
}) {
  return (
    config.xSearchQuerySettings ??
    (config.xSearchQueries ?? [config.xSearchQuery ?? ''])
      .map((query) => query.trim())
      .filter(Boolean)
      .slice(0, 10)
      .map((query) => ({ query, postType: 'both' as const }))
  );
}
