'use server';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { normalizeDiscoveryFilters } from '@/lib/runtime/x/discovery-filters';
import { xSearchQuerySchema } from '@/lib/runtime/x/search-query';
import { type DiscoveryPreviewResult, previewDiscoveryQuery } from '@/lib/server/discovery-preview';

export async function previewXDiscoveryQuery(form: FormData): Promise<DiscoveryPreviewResult> {
  await checkOrigin();
  await requireAdmin();
  const agentId = z.uuid().safeParse(form.get('agentId'));
  const query = xSearchQuerySchema.safeParse({
    query: form.get('query'),
    maxAgeHours: form.get('maxAgeHours') ? Number(form.get('maxAgeHours')) : undefined,
    postType: form.get('postType') ?? 'both',
  });
  if (!agentId.success) return { error: 'Agent not found.' };
  if (!query.success)
    return { error: 'Enter a valid query, post type and max age (0.25–168 hours).' };
  const filtersRaw = form.get('xDiscoveryFilters');
  let filters = undefined;
  if (typeof filtersRaw === 'string' && filtersRaw.trim()) {
    try {
      filters = normalizeDiscoveryFilters(JSON.parse(filtersRaw) as unknown);
    } catch {
      filters = normalizeDiscoveryFilters(undefined);
    }
  }
  return previewDiscoveryQuery({
    agentId: agentId.data,
    query: query.data,
    mission: z.string().max(2000).safeParse(form.get('mission')).data,
    engagementCriteria: z.string().max(12000).safeParse(form.get('engagementCriteria')).data,
    maxPosts: Number(form.get('maxPosts') ?? 10),
    filters,
  });
}
