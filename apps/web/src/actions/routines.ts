'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import {
  routineSetting,
  X_DISCOVERY_ROUTINE,
  X_PUBLISH_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { persistRoutineSetting } from '@/lib/server/routine-mutations';

const fields = z.object({
  agentId: z.uuid(),
  version: z.coerce.number().int().positive(),
  routineId: z.string().max(80),
});

export async function saveRoutine(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const selection = fields.safeParse(Object.fromEntries(form.entries()));
  if (!selection.success) return { error: 'Choose an agent and routine.' };
  const { agentId, version, routineId } = selection.data;
  const definition = channelRoutines().find(({ id }) => id === routineId);
  if (!definition) return { error: 'Choose a built-in routine.' };
  const inbound = definition.trigger === 'inbound';
  const publishing = routineId === X_PUBLISH_ROUTINE;
  const input = routineSetting.safeParse({
    enabled: form.get('enabled') === 'on',
    mode: inbound || publishing ? form.get('mode') : undefined,
    delaySeconds: inbound ? Number(form.get('delaySeconds') ?? NaN) : undefined,
    intervalMinutes:
      routineId === X_DISCOVERY_ROUTINE ? Number(form.get('intervalMinutes') ?? NaN) : undefined,
    intervalHours: publishing
      ? form.get('intervalHours') === ''
        ? null
        : Number(form.get('intervalHours') ?? NaN)
      : undefined,
    publishingInstructions: publishing ? form.get('publishingInstructions') : undefined,
  });
  if (!input.success)
    return { error: 'Check the response delay, interval and publishing instructions.' };
  const result = await persistRoutineSetting(actor, agentId, version, routineId, input.data);
  revalidatePath(`/agents/${agentId}`);
  return result;
}
