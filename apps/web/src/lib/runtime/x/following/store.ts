import { desc, sql } from 'drizzle-orm';

import type { Tx } from '@/lib/db';
import { activeConfiguration } from '@/lib/runtime/active-configuration';
import { configuredRoutine } from '@/lib/runtime/routines/settings';
import { followingRoutine, followingSettings } from '@/lib/runtime/x/following/settings';
import { configurations } from '@/lib/schema';

export async function currentFollowing(tx: Tx, agentId: string) {
  const [row] = await tx
    .select({ config: configurations.config, id: configurations.id })
    .from(configurations)
    .where(activeConfiguration(agentId))
    .orderBy(desc(configurations.version))
    .limit(1);
  const routine = configuredRoutine(row?.config, followingRoutine);
  if (!row || !routine.enabled) return null;
  return { id: row.id, settings: routine.following ?? followingSettings.parse({}) };
}
export async function relationshipCount(tx: Tx, agent: string, account: string) {
  const [row] = await tx.execute<{ count: number }>(
    sql`select count(*)::int as count from x_following where agent_id=${agent} and account_id=${account}`,
  );
  return row.count;
}
export async function occupiedSlots(
  tx: Tx,
  agent: string,
  account: string,
  except: string | null = null,
) {
  const [row] = await tx.execute(sql`select count(*)::int as count from (
    select target_id from x_following where agent_id=${agent} and account_id=${account}
    union select target_id from x_following_dispatch where agent_id=${agent} and account_id=${account} and action_type='x.follow' and intent_id is distinct from ${except}::uuid
    union select i.payload->>'targetId' from action_intents i join outbound_actions o on o.intent_id=i.id
    where i.agent_id=${agent} and i.action_type='x.follow' and i.payload->>'accountId'=${account}
    and o.status in ('queued','sending') and i.id is distinct from ${except}::uuid
  ) slots`);
  return Number(row.count);
}
