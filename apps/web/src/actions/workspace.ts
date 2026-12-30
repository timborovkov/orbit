'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { parseConfigForm, parseConfigSection } from '@/lib/config-form';
import { getPendingApprovalCount } from '@/lib/server/approval-queries';
import {
  persistConfigurationSection,
  persistCredential,
  persistTemplate,
} from '@/lib/server/workspace-mutations';

const uuid = z.uuid();

/** Live refresh for the persistent console Approvals badge (layout does not re-run on client navigations). */
export async function fetchPendingApprovalCount(): Promise<number> {
  await checkOrigin();
  return getPendingApprovalCount();
}

const sectionSaved = {
  brief: 'Brief saved.',
  models: 'AI models saved.',
};

export async function saveConfiguration(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const section = z.enum(['brief', 'models']).parse(form.get('section'));
  const agentId = uuid.parse(form.get('agentId'));
  const version = z.coerce.number().int().positive().parse(form.get('version'));
  const parsed = parseConfigSection(section, form);
  if (!parsed.success)
    return {
      error:
        section === 'brief'
          ? 'Check the name, the time zone and the text lengths.'
          : 'Check the model settings.',
    };
  const saved = await persistConfigurationSection(actor, agentId, version, section, parsed.data);
  if ('error' in saved) return saved;
  if ('changed' in saved)
    return { error: 'These settings were changed in another tab. Reload before saving.' };
  revalidatePath('/');
  revalidatePath(`/agents/${agentId}`);
  return { message: sectionSaved[section] };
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
  revalidatePath('/templates', 'layout');
  revalidatePath('/');
  return { message: 'Template saved. Agents you already have stay as they are.' };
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
