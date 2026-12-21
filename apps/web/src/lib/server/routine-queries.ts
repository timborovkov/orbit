import 'server-only';

import { requireAdmin } from '@/lib/auth';
import { publishingHistory } from '@/lib/runtime/routines/history';

export async function getPublishingActivity(agentId: string) {
  await requireAdmin();
  return publishingHistory(agentId, { limit: 6, sentOnly: true });
}
