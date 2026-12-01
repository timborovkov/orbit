import { and, desc, eq, sql } from 'drizzle-orm';

import type { Db, Tx } from '@/lib/db';
import { agents, configurations } from '@/lib/schema';

// Order matching revisions by version descending to implement follow-latest.
export function activeConfiguration(agentId: string) {
  return and(
    eq(configurations.agentId, agentId),
    sql`${configurations.id} = coalesce(
    (select ${agents.pinnedConfigurationId} from ${agents} where ${agents.id} = ${agentId}),
    ${configurations.id})`,
  );
}
export async function activeConfigurationId(tx: Tx | Db, agentId: string) {
  const [config] = await tx
    .select({ id: configurations.id })
    .from(configurations)
    .where(activeConfiguration(agentId))
    .orderBy(desc(configurations.version))
    .limit(1);
  return config?.id;
}
