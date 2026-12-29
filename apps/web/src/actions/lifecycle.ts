'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { spendCapCentsFromForm, spendFormFields } from '@/lib/budget-money';
import { budgetDefaults, budgetsSchema } from '@/lib/budgets';
import { lifecycleSchema } from '@/lib/lifecycle';
import {
  persistArchived,
  persistBudgets,
  persistLifecycle,
} from '@/lib/server/lifecycle-mutations';

const uuid = z.uuid();

export async function setAgentLifecycle(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const agentId = uuid.parse(form.get('agentId'));
  const lifecycle = lifecycleSchema.safeParse(form.get('lifecycle'));
  if (!lifecycle.success) return { error: 'Choose a valid lifecycle state.' };
  const result = await persistLifecycle(actor, agentId, lifecycle.data);
  revalidatePath('/');
  revalidatePath(`/agents/${agentId}`);
  return result;
}

export async function setAgentArchived(agentId: string, archived: boolean) {
  await checkOrigin();
  const actor = await requireAdmin();
  const result = await persistArchived(actor, uuid.parse(agentId), z.boolean().parse(archived));
  // The navigation on every page lists the agents.
  revalidatePath('/', 'layout');
  return result;
}

export async function saveAgentBudgets(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const agentId = uuid.parse(form.get('agentId'));
  const raw = Object.fromEntries(
    Object.keys(budgetDefaults).map((key) => {
      if (key in spendFormFields) {
        const fields = spendFormFields[key as keyof typeof spendFormFields];
        return [key, spendCapCentsFromForm(form.get(fields.dollars), form.get(fields.unlimited))];
      }
      const value = form.get(key);
      return [key, typeof value === 'string' && value.trim() !== '' ? Number(value) : undefined];
    }),
  );
  const parsed = budgetsSchema.safeParse(raw);
  if (!parsed.success) return { error: 'Check budget values stay within allowed ranges.' };
  const result = await persistBudgets(actor, agentId, parsed.data);
  revalidatePath(`/agents/${agentId}`);
  return result;
}
