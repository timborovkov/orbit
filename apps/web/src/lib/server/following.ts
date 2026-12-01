import 'server-only';
import { sql } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
export async function followingList(agentId: string, page: number) {
  await requireAdmin();
  const store = db();
  const [summary, items] = await Promise.all([
    store.execute<{ count: number; synced_at: string | null; protected_count: number }>(
      sql`select count(f.target_id)::int as count,count(*) filter(where f.pinned or not f.managed)::int as protected_count,max(s.synced_at) as synced_at from x_reply_credentials c left join x_following_sync s on s.agent_id=c.agent_id and s.account_id=c.user_id left join x_following f on f.agent_id=c.agent_id and f.account_id=c.user_id where c.agent_id=${agentId}`,
    ),
    store.execute<{
      target_id: string;
      username: string;
      state: string;
      managed: boolean;
      pinned: boolean;
      reason: string | null;
      followed_at: string | null;
      reviewed_at: string | null;
    }>(
      sql`select f.* from x_following f join x_reply_credentials c on c.agent_id=f.agent_id and c.user_id=f.account_id where f.agent_id=${agentId} order by f.username,f.target_id limit 50 offset ${(page - 1) * 50}`,
    ),
  ]);
  return { summary: summary[0], items };
}
