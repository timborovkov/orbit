import { createHash } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { z } from 'zod';

import type { Db, Tx } from '@/lib/db';
import { readTextBody } from '@/lib/runtime/read-text-body';
import { resolveTregKey } from '@/lib/runtime/treg/settings';
import { tregCredentials } from '@/lib/schema';
import type { TregContract } from '@/lib/treg';

const endpointId = z
  .string()
  .max(220)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/);
const method = z.enum(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']);
const fieldPath = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-zA-Z0-9_.]+$/);
const continuation = z.object({
  id_from: fieldPath,
  poll: z.object({ endpoint: endpointId, param: z.object({ name: fieldPath }) }),
  status: z.object({ path: fieldPath, success: z.array(z.string()), failure: z.array(z.string()) }),
  result: z
    .object({
      path: fieldPath.optional(),
      fetch: endpointId.optional(),
      fetch_param: z.object({ name: fieldPath, value_from: fieldPath.optional() }).optional(),
    })
    .optional(),
  interval: z.number().optional(),
});
const catalogRow = z.object({
  id: endpointId,
  provider: endpointId,
  name: z.string(),
  method,
  path: z.string().min(1),
  kind: z.string().nullish(),
  input: z.record(z.string(), z.unknown()).nullish(),
  cost: z
    .object({
      type: z.string().optional(),
      usd: z.number().nullable().optional(),
      unit: z.string().optional(),
      note: z.string().optional(),
    })
    .nullish(),
  async: z.unknown().optional(),
  daily_free: z.unknown().optional(),
});
async function metadata(path: string, key?: string) {
  const response = await fetch('https://treg.to' + path, {
    headers: key ? { 'X-Treg-Token': key } : {},
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Treg catalog unavailable.');
  }
  return JSON.parse(await readTextBody(response.body, 4_000_000, 'Treg catalog')) as unknown;
}
export async function agentTregKey(store: Db | Tx, agentId: string) {
  const [row] = await store
    .select({ key: tregCredentials.encryptedKey })
    .from(tregCredentials)
    .where(eq(tregCredentials.agentId, agentId));
  return resolveTregKey(agentId, row?.key);
}

function publicContract(
  row: z.infer<typeof catalogRow>,
  effect: TregContract['effect'],
): TregContract {
  const cost = row.cost;
  // A free call that finishes later has no settled price to check, so only direct ones count.
  const free = Boolean(row.daily_free) && !row.async;
  const price =
    cost?.note?.slice(0, 500) ||
    (typeof cost?.usd === 'number'
      ? '$' + cost.usd + ' per ' + (cost.unit ?? 'call')
      : 'Variable price');
  return {
    endpoint: row.id,
    title: row.name.slice(0, 250),
    provider: row.provider,
    kind: row.kind ?? 'data',
    method: row.method,
    path: row.path,
    price: free ? 'Lookups are free up to a daily limit, then: ' + price : price,
    ...(free ? { free } : {}),
    async: Boolean(row.async),
    ...(row.async && continuation.safeParse(row.async).success
      ? { continuation: continuation.parse(row.async) }
      : {}),
    parameters: row.input ?? {},
    effect,
  };
}
export async function getCatalogOperation(id: string, effect: TregContract['effect']) {
  const data = z
    .object({ endpoint: catalogRow })
    .parse(await metadata('/catalog/endpoints/' + encodeURIComponent(endpointId.parse(id))));
  if (data.endpoint.id !== id) throw new Error('Unexpected Treg endpoint.');
  return publicContract(data.endpoint, effect);
}
export async function searchCatalog(query: string, page: number) {
  const size = 10;
  // The search API supports a ranked prefix, rather than a cursor.
  const data = z
    .object({ results: z.array(z.unknown()), total: z.number() })
    .parse(
      await metadata(
        '/catalog/search?' +
          new URLSearchParams({ q: query, limit: String((page + 1) * size) }).toString(),
      ),
    );
  return {
    items: data.results.slice(page * size).flatMap((entry) => {
      const row = catalogRow.safeParse(entry);
      return row.success ? [publicContract(row.data, 'write')] : [];
    }),
    total: data.total,
  };
}
const teamTool = z.object({
  id: z.union([z.string(), z.number()]),
  name: endpointId,
  base_url: z.string(),
});
export async function teamTools(key: string) {
  const rows = z.array(z.unknown()).parse(await metadata('/tools', key));
  return rows.flatMap((entry) => {
    const row = teamTool.safeParse(entry);
    return row.success ? [row.data] : [];
  });
}
export function hashContract(value: unknown): string {
  // PostgreSQL jsonb reorders object keys on persistence.
  const canonical = JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
  return createHash('sha256').update(canonical).digest('hex');
}
export function capabilityFor(contract: TregContract) {
  const { title, price, free, ...bound } = contract;
  return 'treg.' + contract.effect + '.' + hashContract(bound).slice(0, 32);
}
export async function bindTeamTool(
  key: string,
  name: string,
  path: string,
  verb: TregContract['method'],
  effect: TregContract['effect'],
): Promise<TregContract> {
  if (!/^\/(?:[a-zA-Z0-9_-]+\/?)*$/.test(path) || path.length > 512)
    throw new Error('Enter a fixed operation path.');
  const row = (await teamTools(key)).find((t) => t.name === name);
  if (!row) throw new Error('Team tool unavailable.');
  return {
    endpoint: row.name,
    provider: row.name,
    title: row.name + ' ' + path,
    method: verb,
    path,
    kind: 'Team tool',
    price: 'Team provider pricing',
    async: false,
    parameters: {},
    effect,
    credentialBinding: hashContract(key),
    privateBinding: hashContract([key, row.id, row.base_url]),
  };
}
/** The operation as Treg offers it now, once it is known to be the one that was granted. */
export async function verifyContract(contract: TregContract, key: string) {
  const current = contract.privateBinding
    ? await bindTeamTool(key, contract.endpoint, contract.path, contract.method, contract.effect)
    : await getCatalogOperation(contract.endpoint, contract.effect);
  if (capabilityFor(current) !== capabilityFor(contract))
    throw new Error(
      'The Treg operation changed. Remove it under Lookups on Abilities and add it again.',
    );
  return current;
}
