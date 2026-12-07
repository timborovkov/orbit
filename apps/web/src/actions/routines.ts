'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import {
  routineSetting,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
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
  const publishing = definition.publication;
  const window = (name: string) => {
    const start = form.get(name + 'Start');
    const end = form.get(name + 'End');
    return start || end ? { start, end } : undefined;
  };
  const input = routineSetting.safeParse({
    inspectPublicMedia:
      routineId === X_REPLY_ROUTINE ? form.get('inspectPublicMedia') === 'on' : undefined,
    monitorEngagement:
      routineId === X_REPLY_ROUTINE ? form.get('monitorEngagement') === 'on' : undefined,
    following:
      routineId === 'x.following'
        ? {
            strategy: form.get('strategy'),
            cleanup: form.get('cleanup'),
            consider: z
              .string()
              .catch('')
              .parse(form.get('consider'))
              .split(/[\s,]+/)
              .filter(Boolean),
            pins: z
              .string()
              .catch('')
              .parse(form.get('pins'))
              .split(/[\s,]+/)
              .filter(Boolean),
            target: Number(form.get('target')),
            cap: Number(form.get('cap')),
          }
        : undefined,
    enabled: form.get('enabled') === 'on',
    mode: inbound || publishing ? form.get('mode') : undefined,
    delaySeconds: inbound ? Number(form.get('delaySeconds') ?? NaN) : undefined,
    intervalMinutes:
      definition.intervalMinutesDefault === undefined
        ? undefined
        : Number(form.get('intervalMinutes') ?? NaN),
    intervalHours: publishing
      ? form.get('intervalHours') === ''
        ? null
        : Number(form.get('intervalHours') ?? NaN)
      : undefined,
    editorialPolicy:
      routineId === X_PUBLISH_ROUTINE && form.get('editorialEnabled') === 'on'
        ? {
            formats: form.getAll('formats'),
            providerTrends: form.get('providerTrends') === 'on',
            timezone: form.get('timezone'),
            topics: form.get('topics'),
            formatMix: form.get('formatMix'),
            quiet: window('quiet'),
            preferred: window('preferred'),
            ...Object.fromEntries(
              ['weeklyMinimum', 'weeklyMaximum', 'spacingHours', 'dailyLimit'].map((name) => [
                name,
                Number(form.get(name) || NaN),
              ]),
            ),
          }
        : undefined,
    publishingInstructions: publishing ? form.get('publishingInstructions') : undefined,
  });
  if (!input.success && routineId === 'x.following')
    return { error: 'Check handles and limits. The target must fit within the hard cap.' };
  if (!input.success)
    return {
      error: 'Check the response delay, interval, timezone, editorial ranges and posting windows.',
    };
  const result = await persistRoutineSetting(actor, agentId, version, routineId, input.data);
  revalidatePath(`/agents/${agentId}`);
  return result;
}
