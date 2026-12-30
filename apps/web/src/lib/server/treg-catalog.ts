import 'server-only';

import { and, desc, eq, inArray } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import {
  agentTregKey,
  bindTeamTool,
  capabilityFor,
  getCatalogOperation,
  searchCatalog,
  teamTools,
} from '@/lib/runtime/treg/catalog';
import { actionIntents, agents, audit, tregCatalog, tregUsage } from '@/lib/schema';
import { isCatalogCapability, isTregOperation, type TregContract } from '@/lib/treg';

export async function assignedCatalog(ids: string[]) {
  await requireAdmin();
  const grants = ids.filter(isCatalogCapability);
  return grants.length
    ? (await db().select().from(tregCatalog).where(inArray(tregCatalog.id, grants))).map(
        ({ id, contract: c }) => ({
          id,
          title: c.title,
          endpoint: c.endpoint,
          provider: c.provider,
          effect: c.effect,
          method: c.method,
          path: c.path,
        }),
      )
    : [];
}
export async function findTregOperations(
  agentId: string,
  query: string,
  page: number,
  source: 'catalog' | 'team',
) {
  await requireAdmin();
  if (source === 'catalog') {
    if (/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+$/.test(query) && page === 0) {
      try {
        return { items: [await getCatalogOperation(query, 'write')], total: 1 };
      } catch {
        /* Search for a partial ID. */
      }
    }
    return searchCatalog(query, page);
  }
  const key = await agentTregKey(db(), agentId);
  if (!key) throw new Error('A Treg team key is required.');
  const tools = (await teamTools(key)).filter((t) =>
    t.name.toLowerCase().includes(query.toLowerCase()),
  );
  return {
    total: tools.length,
    items: tools.slice(page * 10, (page + 1) * 10).map((tool): TregContract => ({
      endpoint: tool.name,
      title: tool.name,
      provider: tool.name,
      kind: 'Team tool',
      price: 'Team provider pricing',
      effect: 'write',
      parameters: {},
      method: 'GET',
      path: '/',
      async: false,
    })),
  };
}
type GrantRequest = {
  agentId: string;
  revision: number;
  endpoint: string;
  effect: TregContract['effect'];
  source: 'team' | 'catalog';
  method: TregContract['method'];
  path: string;
};
export async function grantTregOperation(actor: string, input: GrantRequest) {
  const key = input.source === 'team' ? await agentTregKey(db(), input.agentId) : undefined;
  if (input.source === 'team' && !key) return { error: 'Configure a Treg key first.' };
  const contract = key
    ? await bindTeamTool(key, input.endpoint, input.path, input.method, input.effect)
    : await getCatalogOperation(input.endpoint, input.effect);
  if (contract.effect === 'lookup' && ['DELETE', 'PATCH', 'PUT'].includes(contract.method))
    return { error: 'Grant this operation as an outbound action.' };
  const suggested = input.source === 'catalog' && isTregOperation(contract.endpoint);
  if (suggested && input.effect !== 'lookup')
    return { error: 'The suggested operation is a read-only lookup.' };
  const id = suggested ? contract.endpoint : capabilityFor(contract);
  return db().transaction(async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.id, input.agentId))
      .for('update');
    if (
      agent?.toolAccessRevision !== input.revision ||
      (key && key !== (await agentTregKey(tx, input.agentId)))
    )
      return { error: 'Access changed. Refresh and review the operation.' };
    const priorIds = agent.enabledTools.filter(isCatalogCapability);
    const prior = priorIds.length
      ? await tx.select().from(tregCatalog).where(inArray(tregCatalog.id, priorIds))
      : [];
    if (
      prior.some(
        (r) =>
          r.id !== id &&
          r.contract.endpoint === contract.endpoint &&
          r.contract.method === contract.method &&
          r.contract.path === contract.path &&
          r.contract.privateBinding === contract.privateBinding,
      )
    )
      return { error: 'Remove the earlier grant for this operation before changing its contract.' };
    // The ID covers what the operation does. Its price may have changed since an earlier grant.
    if (!suggested)
      await tx
        .insert(tregCatalog)
        .values({ id, contract })
        .onConflictDoUpdate({ target: tregCatalog.id, set: { contract } });
    await tx
      .update(agents)
      .set({
        toolAccessRevision: input.revision + 1,
        enabledTools: [...new Set([...agent.enabledTools, id])],
      })
      .where(eq(agents.id, input.agentId));
    await tx.insert(audit).values({
      actor,
      action: `Granted ${contract.method} ${contract.endpoint} ${contract.path} (${contract.effect}, ${id}) to ${input.agentId}`,
    });
    return { message: 'Treg operation granted.' };
  });
}
export async function removeTregOperation(
  actor: string,
  agentId: string,
  id: string,
  revision: number,
) {
  return db().transaction(async (tx) => {
    const [agent] = await tx.select().from(agents).where(eq(agents.id, agentId)).for('update');
    if (agent?.toolAccessRevision !== revision)
      return { error: 'Access changed. Refresh before saving.' };
    await tx
      .update(agents)
      .set({
        toolAccessRevision: revision + 1,
        enabledTools: agent.enabledTools.filter((value) => value !== id),
      })
      .where(eq(agents.id, agentId));
    await tx
      .insert(audit)
      .values({ actor, action: `Revoked Treg operation ${id} from agent ${agentId}` });
    return { message: 'Treg operation removed.' };
  });
}
export async function changeTregCaps(
  actor: string,
  agentId: string,
  revision: number,
  day: number | null,
  month: number | null,
) {
  return db().transaction(async (tx) => {
    const [agent] = await tx.select().from(agents).where(eq(agents.id, agentId)).for('update');
    if (agent?.toolAccessRevision !== revision)
      return { error: 'Access changed. Refresh before saving.' };
    await tx
      .update(agents)
      .set({ tregDailyCents: day, tregMonthlyCents: month, toolAccessRevision: revision + 1 })
      .where(eq(agents.id, agentId));
    await tx.insert(audit).values({
      actor,
      action: `Updated Treg daily and monthly caps for ${agentId}: ${day ?? 'unlimited'} / ${month ?? 'unlimited'} cents`,
    });
    return { message: 'Treg caps saved.' };
  });
}

export async function recentTregActivity(agentId: string) {
  await requireAdmin();
  return db()
    .select({
      id: tregUsage.intentId,
      operation: actionIntents.actionType,
      endpoint: tregCatalog.contract,
      status: tregUsage.status,
      charged: tregUsage.chargedMicro,
      held: tregUsage.reservedMicro,
      excerpt: tregUsage.excerpt,
      media: tregUsage.mediaKey,
      at: tregUsage.createdAt,
    })
    .from(tregUsage)
    .innerJoin(actionIntents, eq(tregUsage.intentId, actionIntents.id))
    .leftJoin(tregCatalog, eq(tregCatalog.id, actionIntents.actionType))
    .where(eq(tregUsage.agentId, agentId))
    .orderBy(desc(tregUsage.createdAt))
    .limit(10)
    .then((rows) =>
      rows.map(({ endpoint, media, at, ...row }) => ({
        ...row,
        operation: endpoint?.title ?? row.operation,
        media: Boolean(media),
        at: at.toISOString(),
      })),
    );
}

export async function tregMediaKey(agentId: string, intentId: string) {
  await requireAdmin();
  const [row] = await db()
    .select({ key: tregUsage.mediaKey })
    .from(tregUsage)
    .where(and(eq(tregUsage.agentId, agentId), eq(tregUsage.intentId, intentId)));
  return row?.key;
}
