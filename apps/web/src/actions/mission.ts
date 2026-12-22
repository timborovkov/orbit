'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { cadenceSchema, scheduleText } from '@/lib/runtime/schedules/cadence';
import {
  messageMission,
  moveSchedule,
  persistSchedule,
  removeSchedule,
} from '@/lib/server/mission';

const message = z.object({ agentId: z.uuid(), text: z.string().trim().min(1).max(16_000) });

export async function sendMissionMessage(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = message.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: 'Write a message of up to 16,000 characters.' };
  const result = await messageMission(actor, parsed.data.agentId, parsed.data.text);
  revalidatePath(`/agents/${parsed.data.agentId}`);
  return result;
}

const schedule = z.object({
  agentId: z.uuid(),
  scheduleId: z.uuid().optional(),
  routineId: z.string().max(80).optional(),
  text: scheduleText,
  every: z.enum(['once', 'hours', 'day', 'week', 'month']),
  /** An instant, because only the browser knows the reader's time zone. */
  at: z.iso
    .datetime()
    .transform((at) => new Date(at))
    .optional(),
});

export async function saveSchedule(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = schedule.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: 'Write what to remind it of, and choose when.' };
  const { agentId, scheduleId, routineId, text, every, at } = parsed.data;
  const cadence =
    every === 'once'
      ? null
      : cadenceSchema.safeParse({
          every,
          hours: Number(form.get('hours')),
          time: form.get('time'),
          days: form.getAll('days').map(Number),
          day: Number(form.get('day')),
        });
  if (cadence && !cadence.success) return { error: 'Choose how often it comes back.' };
  const result = await persistSchedule(
    actor,
    agentId,
    { text, cadence: cadence?.data ?? null, at, routineId },
    scheduleId,
  );
  revalidatePath(`/agents/${agentId}`);
  return 'error' in result ? { error: result.error } : { message: result.message };
}

const move = z.object({
  agentId: z.uuid(),
  scheduleId: z.uuid(),
  at: z.union([z.literal('skip'), z.iso.datetime().transform((at) => new Date(at))]),
});

export async function changeScheduleTime(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = move.safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: 'Choose a time in the future.' };
  const { agentId, scheduleId, at } = parsed.data;
  const result = await moveSchedule(actor, agentId, scheduleId, at);
  revalidatePath(`/agents/${agentId}`);
  return result;
}

export async function deleteSchedule(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({ agentId: z.uuid(), scheduleId: z.uuid() })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: 'Choose a schedule.' };
  const result = await removeSchedule(actor, parsed.data.agentId, parsed.data.scheduleId);
  revalidatePath(`/agents/${parsed.data.agentId}`);
  return result;
}
