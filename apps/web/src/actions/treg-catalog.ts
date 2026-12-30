'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import {
  changeTregCaps,
  findTregOperations,
  grantTregOperation,
  removeTregOperation,
} from '@/lib/server/treg-catalog';
import { isCatalogCapability, type TregContract } from '@/lib/treg';

const base = z.object({ agentId: z.uuid(), revision: z.coerce.number().int().positive() });
const source = z.enum(['catalog', 'team']);
export async function searchTreg(
  input: unknown,
): Promise<{ items: TregContract[]; total: number; error?: string }> {
  await checkOrigin();
  await requireAdmin();
  const parsed = z
    .object({
      agentId: z.uuid(),
      query: z.string().trim().max(200),
      page: z.number().int().min(0).max(100),
      source,
    })
    .safeParse(input);
  if (!parsed.success)
    return { items: [], total: 0, error: 'Enter a shorter keyword or operation ID.' };
  const { agentId, query, page, source: kind } = parsed.data;
  try {
    return await findTregOperations(agentId, query, page, kind);
  } catch {
    return {
      items: [],
      total: 0,
      error: 'Treg could not load this catalog. Check the connection and try again.',
    };
  }
}
export async function grantCatalogTool(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const data = base
    .extend({
      endpoint: z.string().regex(/^[\w.-]{1,220}$/),
      source,
      effect: z.enum(['lookup', 'write']),
      method: z.enum(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']),
      path: z.string().max(512),
    })
    .safeParse(Object.fromEntries(form));
  if (!data.success) return { error: 'Choose an operation, method and effect.' };
  try {
    const result = await grantTregOperation(actor, data.data);
    revalidatePath('/agents/' + data.data.agentId);
    return result;
  } catch {
    return { error: 'Unable to bind this Treg operation. Check the catalog and fixed path.' };
  }
}
export async function revokeCatalogTool(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const data = base
    .extend({ id: z.string().refine(isCatalogCapability) })
    .safeParse(Object.fromEntries(form));
  if (!data.success) return { error: 'Invalid Treg operation.' };
  const result = await removeTregOperation(
    actor,
    data.data.agentId,
    data.data.id,
    data.data.revision,
  );
  revalidatePath('/agents/' + data.data.agentId);
  return result;
}
export async function saveTregCaps(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const cap = z.union([
    z.literal('').transform(() => null),
    z.coerce
      .number()
      .min(0)
      .max(1_000_000)
      .transform((dollars) => Math.round(dollars * 100)),
  ]);
  const data = base.extend({ day: cap, month: cap }).safeParse(Object.fromEntries(form));
  if (!data.success)
    return { error: 'Enter an amount in dollars, or leave it empty for no limit.' };
  const { agentId, revision, day, month } = data.data;
  const result = await changeTregCaps(actor, agentId, revision, day, month);
  revalidatePath('/agents/' + agentId);
  return result;
}
