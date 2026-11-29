'use server';
import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { dmBody, dmMode } from '@/lib/runtime/x/dm/input';
import { reviewProposedAction } from '@/lib/server/policy-mutations';
import { saveDmSettings } from '@/lib/server/x-dm';

export async function updateDmSettings(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const input = z
    .object({ agentId: z.uuid(), connectionId: z.uuid(), mode: dmMode })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return { error: 'Choose a valid account and reply mode.' };
  const { agentId, connectionId, mode } = input.data;
  const result = await saveDmSettings(
    actor,
    agentId,
    connectionId,
    form.get('enabled') === 'on',
    mode,
  );
  revalidatePath('/agents/' + agentId);
  return result;
}

export async function reviewDm(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const input = z
    .object({
      agentId: z.uuid(),
      intentId: z.uuid(),
      threadId: z.uuid(),
      decision: z.enum(['approved', 'rejected']),
      draft: dmBody.optional(),
    })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return { error: 'Choose a valid DM draft.' };
  const { agentId, intentId, decision, threadId, draft } = input.data;
  if (decision === 'approved' && !draft) return { error: 'Enter reply text.' };
  const result = await reviewProposedAction(actor, agentId, intentId, decision, {
    dmReview: { threadId, draft: draft ?? '' },
  });
  revalidatePath('/agents/' + agentId);
  revalidatePath('/approvals');
  return result;
}
