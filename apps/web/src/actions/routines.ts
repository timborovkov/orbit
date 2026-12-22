'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { parseDiscoveryForm } from '@/lib/config-form';
import { type AgentConfig, configValues } from '@/lib/runtime/config';
import {
  routineSetting,
  X_DISCOVERY_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { followingRoutine } from '@/lib/runtime/x/following/settings';
import { persistRoutineSetting } from '@/lib/server/routine-mutations';

const fields = z.object({
  choice: z.enum(['off', 'read', 'ask', 'auto']),
  agentId: z.uuid(),
  version: z.coerce.number().int().positive(),
  routineId: z.string().max(80),
});

const suggestions = [
  ['x.follow', 'suggestFollows'],
  ['x.unfollow', 'suggestUnfollows'],
] as const;

/** Allowed with neither suggestion it would have nothing to do, so both are allowed. */
function followingGrants(form: FormData, choice: string | undefined) {
  if (choice === 'off') return { 'x.follow': false, 'x.unfollow': false };
  const wanted = suggestions.map(([action, name]) => [action, form.get(name) === 'on'] as const);
  if (choice) {
    const none = wanted.every(([, allowed]) => !allowed);
    return Object.fromEntries(wanted.map(([action, allowed]) => [action, allowed || none]));
  }
  // Another setting leaves the permissions alone. Only its own box says so with its old value.
  return Object.fromEntries(
    suggestions.flatMap(([action, name]) =>
      form.has(`${name}Was`) && (form.get(`${name}Was`) === 'on') !== form.has(name)
        ? [[action, form.has(name)]]
        : [],
    ),
  );
}

const handles = (value: unknown) =>
  z
    .string()
    .catch('')
    .parse(value)
    .split(/[\s,]+/)
    .filter(Boolean);
const optionalNumber = (value: FormDataEntryValue | null) => (value ? Number(value) : undefined);

const sharedSettings = configValues.pick({ timeZone: true, limits: true });

export async function saveRoutine(
  form: FormData,
): Promise<{ error?: string; message?: string; notice?: string }> {
  await checkOrigin();
  const actor = await requireAdmin();
  const selection = fields.safeParse(Object.fromEntries(form.entries()));
  if (!selection.success) return { error: 'Choose what the agent should do.' };
  const { agentId, version, routineId } = selection.data;
  // Only choosing how much it may do gives permission. Changing another setting never does.
  const choice = form.get('chosen') === 'on' ? selection.data.choice : undefined;
  const window = (name: string) => {
    const start = form.get(name + 'Start');
    const end = form.get(name + 'End');
    return start || end ? { start, end } : undefined;
  };
  const input = routineSetting.safeParse({
    ...(routineId === X_REPLY_ROUTINE && {
      inspectPublicMedia: form.get('inspectPublicMedia') === 'on',
      monitorEngagement: form.get('monitorEngagement') === 'on',
    }),
    ...(routineId === followingRoutine && {
      following: {
        strategy: form.get('strategy'),
        cleanup: form.get('cleanup'),
        consider: handles(form.get('consider')),
        pins: handles(form.get('pins')),
        target: Number(form.get('target')),
        cap: Number(form.get('cap')),
      },
    }),
    ...(routineId === X_PUBLISH_ROUTINE && {
      publishingInstructions: form.get('publishingInstructions'),
      editorialPolicy:
        form.get('editorialEnabled') === 'on'
          ? {
              formats: form.getAll('formats'),
              providerTrends: form.get('providerTrends') === 'on',
              topics: form.get('topics'),
              formatMix: form.get('formatMix'),
              preferred: window('preferred'),
              weeklyMinimum: Number(form.get('weeklyMinimum') || NaN),
              weeklyMaximum: Number(form.get('weeklyMaximum') || NaN),
            }
          : undefined,
    }),
  });
  if (!input.success)
    return {
      error:
        routineId === followingRoutine
          ? 'Check handles and limits. The target must fit within the hard cap.'
          : 'Check the hours and how many posts a week.',
    };
  const parsed = sharedSettings.safeParse({
    timeZone: form.get('timeZone') || undefined,
    limits: {
      responseDelaySeconds: Number(form.get('responseDelaySeconds') || NaN),
      quietHours: window('quiet'),
      maxPostsPerDay: optionalNumber(form.get('maxPostsPerDay')),
      postSpacingHours: optionalNumber(form.get('postSpacingHours')),
    },
  });
  if (!parsed.success)
    return { error: 'Check the wait before answers, the hours, the timezone and the daily limit.' };
  let shared: Partial<AgentConfig> = parsed.data;
  if (routineId === X_DISCOVERY_ROUTINE) {
    const discovery = parseDiscoveryForm(form);
    if (!discovery.success) return { error: 'Check the searches.' };
    const { xSearchQuerySettings, xSearchQueries, xSearchQuery, xDiscoveryPaused } = discovery.data;
    shared = {
      ...shared,
      xSearchQuerySettings,
      xSearchQueries,
      xSearchQuery,
      xDiscoveryPaused: choice ? choice === 'off' : xDiscoveryPaused,
    };
  }
  const result = await persistRoutineSetting(actor, agentId, version, routineId, input.data, {
    choice,
    grants: routineId === followingRoutine ? followingGrants(form, choice) : undefined,
    shared,
  });
  revalidatePath(`/agents/${agentId}`);
  return result;
}
