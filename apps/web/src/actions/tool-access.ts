'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { db } from '@/lib/db';
import { startingToolLibrary } from '@/lib/server/starting-tools';
import { persistToolDefaults, persistToolExceptions } from '@/lib/server/tool-access-mutations';
import { toolDefaultsSchema, toolExceptionSchema } from '@/lib/tool-access';

function jsonValue(value: FormDataEntryValue | null) {
  if (typeof value !== 'string' || value.length > 100_000) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}
export async function saveToolExceptions(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const input = z
    .object({
      id: z.uuid(),
      revision: z.coerce.number().int().positive(),
      exceptions: z.array(toolExceptionSchema).max(250),
    })
    .safeParse({
      id: form.get('agentId'),
      revision: form.get('revision'),
      exceptions: jsonValue(form.get('exceptions')),
    });
  if (!input.success) return { error: 'Choose valid tool exceptions.' };
  const { id, revision, exceptions } = input.data;
  const result = await persistToolExceptions(actor, id, revision, exceptions);
  revalidatePath('/agents/' + id);
  return result;
}
export async function saveStartingTools(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const input = z
    .object({
      template: z.string().min(1).max(200).nullable(),
      revision: z.coerce.number().int().positive(),
      defaults: toolDefaultsSchema,
    })
    .safeParse({
      template: form.get('template'),
      revision: form.get('revision'),
      defaults: jsonValue(form.get('defaults')),
    });
  if (!input.success) return { error: 'Choose valid starting tools.' };
  const { template, revision, defaults } = input.data;
  const { options: startingTools } = await startingToolLibrary(db());
  if (![...defaults.grant, ...defaults.remove].every((id) => Object.hasOwn(startingTools, id)))
    return { error: 'Unknown starting grant.' };
  const result = await persistToolDefaults(actor, template, revision, defaults);
  revalidatePath('/templates');
  return result;
}
