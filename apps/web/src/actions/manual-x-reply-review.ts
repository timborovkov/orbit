'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { setManualXReplyReview } from '@/lib/server/manual-x-reply-cutover';
import { reviewXReply, reviewXReplyInput } from '@/lib/server/manual-x-reply-reviews';
import { applyXReplyPreference, xReplyPreferenceInput } from '@/lib/server/x-reply-preferences';

export async function changeManualXReplyReview(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const input = z
    .object({ agentId: z.uuid(), enabled: z.enum(['true', 'false']) })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return { error: 'Choose an agent and reply review setting.' };
  const { agentId, enabled } = input.data;
  const result = await setManualXReplyReview(actor, agentId, enabled === 'true');
  if (result.error) return result;
  revalidatePath('/agents/' + agentId);
  revalidatePath('/approvals');
  return {
    message:
      enabled === 'true' ? 'Manual X reply review enabled.' : 'Manual X reply review disabled.',
  };
}

export async function submitXReplyReview(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const input = reviewXReplyInput.safeParse(Object.fromEntries(form));
  if (!input.success)
    return {
      error:
        input.error.issues.find(({ path }) => path[0] === 'url')?.message ??
        'Check the wording and review fields, then try again.',
    };
  const result = await reviewXReply(actor, input.data);
  revalidatePath('/agents/' + input.data.agentId);
  return result;
}

export async function approveXReplyPreference(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const input = xReplyPreferenceInput.safeParse({
    ...Object.fromEntries(form),
    targets: form.getAll('targets'),
  });
  if (!input.success) return { error: 'Enter a preference and select at least one agent.' };
  const result = await applyXReplyPreference(actor, input.data);
  if (result.error) return result;
  const agentIds = new Set([
    input.data.agentId,
    ...input.data.targets.map((target) => target.split(':')[0]),
  ]);
  for (const id of agentIds) revalidatePath('/agents/' + id);
  return result;
}
