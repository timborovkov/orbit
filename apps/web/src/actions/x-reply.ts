'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { xPublishingSettings } from '@/lib/runtime/x/publication-input';
import { xUserAccessToken } from '@/lib/runtime/x/reply-input';
import {
  connectXReplyAccount,
  disconnectXReplyAccount,
  queueXPublicationPreview,
  recordXReplyApproval,
  saveXPublishingSettings,
  startXOAuth,
} from '@/lib/server/x-reply-connection';

const connectionSelection = z.union([z.uuid(), z.literal('').transform(() => null)]);

export async function saveXReplyConnection(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const agentId = z.uuid().safeParse(form.get('agentId'));
  if (!agentId.success) return { error: 'Choose a valid agent.' };
  const connection = connectionSelection.safeParse(form.get('connectionId'));
  if (!connection.success) return { error: 'Choose a valid X connection.' };
  if (form.get('disconnect') === 'true') {
    if (!connection.data) return { error: 'Choose a valid X connection.' };
    const result = await disconnectXReplyAccount(actor, agentId.data, connection.data);
    revalidatePath(`/agents/${agentId.data}`);
    return result;
  }
  const decision = form.get('approval');
  if (decision === 'confirm' || decision === 'remove') {
    if (decision === 'confirm' && form.get('platformApproval') !== 'on') {
      return { error: 'Confirm prior written approval from X.' };
    }
    if (!connection.data) return { error: 'Choose a valid X connection.' };
    const result = await recordXReplyApproval(
      actor,
      agentId.data,
      connection.data,
      decision === 'confirm',
    );
    revalidatePath(`/agents/${agentId.data}`);
    return result;
  }
  const token = xUserAccessToken.safeParse(form.get('token'));
  if (!token.success) return { error: 'Enter an X user access token.' };
  const result = await connectXReplyAccount(actor, agentId.data, token.data, connection.data);
  revalidatePath(`/agents/${agentId.data}`);
  return result;
}

export async function authorizeXAccount(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const agentId = z.uuid().safeParse(form.get('agentId'));
  if (!agentId.success) redirect('/');
  const connection = connectionSelection.safeParse(form.get('connectionId'));
  const result = connection.success
    ? await startXOAuth(actor, agentId.data, connection.data).catch(() => null)
    : null;
  redirect(
    result?.url?.href ?? `/agents/${agentId.data}?tab=access&access=approvals&xConnection=failed`,
  );
}

export async function updateXPublishing(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const agentId = z.uuid().safeParse(form.get('agentId'));
  const connectionId = z.uuid().safeParse(form.get('connectionId'));
  const interval = form.get('postIntervalHours');
  const settings = xPublishingSettings.safeParse({
    mentionsEnabled: form.get('mentionsEnabled') === 'on',
    postAutomatic: form.get('postAutomatic') === 'on',
    postIntervalHours: interval === '' ? null : Number(interval),
    postPublicMaterial: form.get('postPublicMaterial'),
  });
  if (!agentId.success || !connectionId.success || !settings.success)
    return { error: 'Enter a posting interval of 6 to 168 hours or leave it blank.' };
  const result = await saveXPublishingSettings(
    actor,
    agentId.data,
    connectionId.data,
    settings.data,
  );
  revalidatePath(`/agents/${agentId.data}`);
  return result;
}

export async function previewXPost(form: FormData) {
  await checkOrigin();
  await requireAdmin();
  const agentId = z.uuid().safeParse(form.get('agentId'));
  if (!agentId.success) return { error: 'Choose a valid agent.' };
  const connectionId = z.uuid().safeParse(form.get('connectionId'));
  if (!connectionId.success) return { error: 'Choose a valid X connection.' };
  const result = await queueXPublicationPreview(agentId.data, connectionId.data);
  revalidatePath(`/agents/${agentId.data}`);
  return result;
}
