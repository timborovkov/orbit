'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { parseDiscoveryForm } from '@/lib/config-form';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import type { AgentConfig } from '@/lib/runtime/config';
import {
  routineSetting,
  X_DISCOVERY_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { followingRoutine } from '@/lib/runtime/x/following/settings';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import { persistRoutineSetting } from '@/lib/server/routine-mutations';

// The one control of an activity: whether it runs, and what happens before something goes out.
const choices = {
  off: undefined,
  read: 'disabled',
  ask: 'approval',
  auto: 'automatic',
} as const;

const fields = z.object({
  choice: z.enum(['off', 'read', 'ask', 'auto']),
  agentId: z.uuid(),
  version: z.coerce.number().int().positive(),
  routineId: z.string().max(80),
});

function sendingPermission(routineId: string): Record<string, boolean> {
  if (routineId === X_PUBLISH_ROUTINE) return { [X_POST_ACTION]: true };
  if (routineId === X_REPLY_ROUTINE || routineId === X_DISCOVERY_ROUTINE)
    return { [X_REPLY_ACTION]: true };
  return {};
}

const suggestions = [
  ['x.follow', 'suggestFollows'],
  ['x.unfollow', 'suggestUnfollows'],
] as const;

function followingPermissions(form: FormData, switchedOn: boolean, on: boolean) {
  const wanted = suggestions.map(([action, name]) => [action, form.get(name) === 'on'] as const);
  const none = wanted.every(([, allowed]) => !allowed);
  // Switched on with neither, it would have nothing to do.
  if (switchedOn) return Object.fromEntries(wanted.map(([action, is]) => [action, is || none]));
  const changed = suggestions.filter(
    ([, name]) => form.has(`${name}Was`) && (form.get(`${name}Was`) === 'on') !== form.has(name),
  );
  if (!changed.length) return {};
  // Before the first choice both only look allowed, so both are settled together.
  if (!on) return Object.fromEntries(wanted);
  return Object.fromEntries(changed.map(([action, name]) => [action, form.has(name)]));
}

export async function saveRoutine(
  form: FormData,
): Promise<{ error?: string; message?: string; notice?: string }> {
  await checkOrigin();
  const actor = await requireAdmin();
  const selection = fields.safeParse(Object.fromEntries(form.entries()));
  if (!selection.success) return { error: 'Choose what the agent should do.' };
  const { agentId, version, routineId, choice } = selection.data;
  const on = choice !== 'off';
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
      routineId === followingRoutine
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
    enabled: on,
    // Switching off keeps the earlier choice.
    mode:
      inbound || publishing || routineId === X_DISCOVERY_ROUTINE
        ? (choices[choice] ?? form.get('mode') ?? undefined)
        : undefined,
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
  if (!input.success && routineId === followingRoutine)
    return { error: 'Check handles and limits. The target must fit within the hard cap.' };
  if (!input.success)
    return {
      error: 'Check the response delay, interval, timezone, editorial ranges and posting windows.',
    };
  let discovery: Partial<AgentConfig> | undefined;
  if (routineId === X_DISCOVERY_ROUTINE) {
    const parsed = parseDiscoveryForm(form);
    if (!parsed.success) return { error: 'Check the searches and filters.' };
    discovery = { ...parsed.data, xDiscoveryPaused: !on };
    if (on && !configuredXQueries(discovery).length)
      return { error: 'Add something to search for first.' };
  }
  // Only choosing how it works gives permission. Changing another setting never does.
  const chosen = form.get('chosen') === 'on';
  const permissions =
    routineId === followingRoutine
      ? followingPermissions(form, chosen && on, on)
      : chosen && (choice === 'ask' || choice === 'auto')
        ? sendingPermission(routineId)
        : {};
  const result = await persistRoutineSetting(actor, agentId, version, routineId, input.data, {
    permissions,
    discovery,
    chosen,
  });
  revalidatePath(`/agents/${agentId}`);
  return result;
}
