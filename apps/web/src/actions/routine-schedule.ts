'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { changePlannedPost, checkRoutineNow } from '@/lib/server/routine-schedule';

const planned = z.object({
  agentId: z.uuid(),
  jobId: z.uuid(),
  /** Leaves this time out instead of moving it. */
  skip: z.literal('true').optional(),
  at: z.iso
    .datetime()
    .transform((at) => new Date(at))
    .refine((at) => at.getTime() < Date.now() + 60 * 86_400_000)
    .optional(),
});

export async function changePlannedPostTime(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = planned.safeParse(Object.fromEntries(form));
  if (!parsed.success || (!parsed.data.skip && !parsed.data.at))
    return { error: 'Choose a time within the next 60 days.' };
  const { agentId, jobId, at } = parsed.data;
  const result = await changePlannedPost(actor, agentId, jobId, at ? { move: at } : { skip: true });
  revalidatePath(`/agents/${agentId}`);
  return result;
}

const check = z.object({
  agentId: z.uuid(),
  routineId: z.enum(['x.discovery', 'x.public-replies', 'x_dm.inbox', 'x.following']),
});

export async function checkRoutine(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = check.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: 'Choose a routine to check.' };
  const result = await checkRoutineNow(actor, parsed.data.agentId, parsed.data.routineId);
  revalidatePath(`/agents/${parsed.data.agentId}`);
  return result;
}
