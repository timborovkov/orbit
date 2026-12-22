'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { apiTokenInput, createApiToken, revokeApiToken } from '@/lib/server/api-tokens';

export async function createApiTokenAction(
  form: FormData,
): Promise<{ error: string } | { token: string; name: string }> {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = apiTokenInput.safeParse({
    name: form.get('name'),
    scope: form.get('scope'),
    expiresInDays: form.get('expiresInDays'),
  });
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message ?? 'Check the name, scope and expiry.' };
  const result = await createApiToken(actor, parsed.data);
  if ('error' in result) return result;
  revalidatePath('/settings', 'layout');
  return { token: result.token, name: result.row.name };
}

export async function revokeApiTokenAction(form: FormData): Promise<void> {
  await checkOrigin();
  const actor = await requireAdmin();
  await revokeApiToken(actor, z.uuid().parse(form.get('tokenId')));
  revalidatePath('/settings', 'layout');
  revalidatePath('/');
}
