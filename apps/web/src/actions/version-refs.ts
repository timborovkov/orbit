'use server';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { changeRef } from '@/lib/server/version-refs';

export async function updateVersionRef(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const { agentId, op, target, expected, name } = z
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
    .parse(Object.fromEntries(form));
  if (['create', 'move', 'remove'].includes(op) && !name) throw new Error('Tag name required.');
  const error = await changeRef(actor, agentId, op, target, expected || null, name ?? '');
  const path = '/agents/' + agentId;
  revalidatePath(path);
  revalidatePath(path + '/versions');
  revalidatePath('/evaluations');
  redirect(path + '/versions' + (error ? '?error=' + encodeURIComponent(error) : ''));
}
