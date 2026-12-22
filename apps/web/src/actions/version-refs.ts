'use server';
import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { changeRef } from '@/lib/server/version-refs';

export async function updateVersionRef(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({
      agentId: z.uuid(),
      op: z.enum(['create', 'move', 'remove', 'pin', 'follow']),
      target: z.uuid(),
      expected: z.uuid().or(z.literal('')).optional(),
      name: z
        .string()
        .trim()
        .regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,63}$/)
        .optional(),
    })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return { error: 'Use letters, numbers, dots, dashes, underscores and slashes in a name.' };
  const { agentId, op, target, expected, name } = parsed.data;
  if (['create', 'move', 'remove'].includes(op) && !name) return { error: 'Enter a name.' };
  const error = await changeRef(actor, agentId, op, target, expected || null, name ?? '');
  if (error) return { error };
  const path = '/agents/' + agentId;
  revalidatePath(path);
  revalidatePath(path + '/versions');
  revalidatePath('/evaluations');
  return { message: 'Saved.' };
}
