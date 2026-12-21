'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { parseConfigForm } from '@/lib/config-form';
import {
  persistConfiguration,
  persistCredential,
  persistTemplate,
} from '@/lib/server/workspace-mutations';
import { getPendingApprovalCount } from '@/lib/server/workspace-queries';

const uuid = z.uuid();

/** Live refresh for the persistent console Approvals badge (layout does not re-run on client navigations). */
export async function fetchPendingApprovalCount(): Promise<number> {
  await checkOrigin();
  return getPendingApprovalCount();
}

export async function saveConfiguration(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = parseConfigForm(form);
  if (!parsed.success)
    return {
      error: 'Check the name, text lengths and model settings.',
    };
  const agentId = uuid.parse(form.get('agentId'));
  const version = z.coerce.number().int().positive().parse(form.get('version'));
  const saved = await persistConfiguration(actor, agentId, version, parsed.data);
  if (!saved) return { error: 'This configuration changed in another tab. Reload before saving.' };
  if (saved !== true) return saved;
  revalidatePath('/');
  revalidatePath(`/agents/${agentId}`);
  return { message: `Saved configuration v${version + 1}.` };
}
export async function saveTemplate(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  // Template name is supplied when creating an agent, not inherited.
  const parsed = parseConfigForm(form, { name: 'New agent' });
  if (!parsed.success) return { error: 'Check text lengths and model settings.' };
  const id = z.string().max(80).parse(form.get('templateId'));
  const revision = z.coerce.number().int().positive().parse(form.get('revision'));
  const saved = await persistTemplate(actor, id, revision, parsed.data);
  if (!saved) return { error: 'Template changed in another tab. Reload before saving.' };
  if (saved !== true) return saved;
  revalidatePath('/templates');
  revalidatePath('/');
  return { message: 'Template defaults saved. Existing agents are unchanged.' };
}
export async function saveCredential(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const agentId = uuid.parse(form.get('agentId'));
  const secret = z.string().trim().max(512).safeParse(form.get('credential'));
  const revoke = form.get('revoke') === 'true';
  if (!revoke && (!secret.success || !secret.data || /\s/.test(secret.data)))
    return { error: 'Enter an OpenRouter API key without spaces.' };
  const result = await persistCredential(actor, agentId, secret.success ? secret.data : '', revoke);
  if ('error' in result) return result;
  revalidatePath(`/agents/${agentId}`);
  return result;
}
