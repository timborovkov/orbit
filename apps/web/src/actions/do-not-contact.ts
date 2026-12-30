'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { addDoNotContact, removeDoNotContact } from '@/lib/server/do-not-contact';

const entry = z.object({
  contact: z.string().trim().min(1, 'Enter who to add.').max(320, 'That contact is too long.'),
  reason: z.string().trim().min(1, 'Enter a reason.').max(500, 'Keep the reason short.'),
});

export async function addDoNotContactAction(form: FormData): Promise<{ error?: string }> {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = entry.safeParse({ contact: form.get('contact'), reason: form.get('reason') });
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message ?? 'Check the contact and reason.' };
  const result = await addDoNotContact(actor, parsed.data);
  if ('error' in result) return result;
  revalidatePath('/settings', 'layout');
  return {};
}

export async function removeDoNotContactAction(form: FormData): Promise<void> {
  await checkOrigin();
  const actor = await requireAdmin();
  await removeDoNotContact(actor, z.string().min(1).max(320).parse(form.get('recipient')));
  revalidatePath('/settings', 'layout');
}
