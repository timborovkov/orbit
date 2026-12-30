'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { consentScope, recipientId } from '@/lib/policy/scopes';
import { X_REPLY_ACTION, xRecipientId } from '@/lib/runtime/x/reply-input';
import { persistActionMode } from '@/lib/server/action-mode';
import { persistApprovalLimits } from '@/lib/server/lifecycle-mutations';
import {
  persistBrowserTaskGrant,
  persistChannelGrant,
  persistConsentRequirements,
  persistFeedGrant,
  recordConsent,
  reviewProposedAction,
  reviewProposedActionsBulk,
} from '@/lib/server/policy-mutations';

/** From which amount on the agent must ask, and how long a request waits for an answer. */
export async function saveApprovalLimits(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const fields = z
    .object({ agentId: z.uuid(), configurationVersion: z.coerce.number().int().positive() })
    .safeParse(Object.fromEntries(form));
  if (!fields.success) return { error: 'Choose a valid agent and configuration.' };
  const { agentId, configurationVersion } = fields.data;
  const optional = <T extends z.ZodType>(name: string, schema: T) =>
    z
      .preprocess((value) => (typeof value === 'string' && value.trim() ? value : null), schema)
      .safeParse(form.get(name));
  const hours = optional(
    'approvalExpiresAfterHours',
    z.coerce.number().int().min(1).max(720).nullable(),
  );
  if (!hours.success) return { error: 'Enter between 1 and 720 hours.' };
  const dollars = optional(
    'approvalSpendDollars',
    z.coerce.number().min(0.01).max(1_000_000).nullable(),
  );
  if (!dollars.success) return { error: 'Enter an amount above zero.' };
  const result = await persistApprovalLimits(actor, agentId, configurationVersion, {
    approvalExpiresAfterHours: hours.data,
    approvalSpendCents: dollars.data === null ? null : Math.round(dollars.data * 100),
  });
  revalidatePath(`/agents/${agentId}`);
  revalidatePath('/approvals');
  return result;
}

/** How much the agent may do of one action that is not part of a routine. */
export async function saveActionMode(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const mode = z.enum(['off', 'ask', 'auto']);
  const parsed = z
    .object({ agentId: z.uuid(), type: z.string().max(80), choice: mode, was: mode })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: 'Choose what the agent may do.' };
  const { agentId, ...change } = parsed.data;
  const result = await persistActionMode(actor, agentId, change);
  revalidatePath(`/agents/${agentId}`);
  revalidatePath('/approvals');
  return result;
}

export async function saveConsent(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({
      agentId: z.uuid(),
      recipient: recipientId,
      scope: consentScope,
      evidence: z.string().trim().min(1).max(1000),
      outcome: z.enum(['grant', 'revoke']),
    })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: 'Enter a recipient, a scope, and an evidence reference.' };
  const { outcome, ...fields } = parsed.data;
  if (fields.scope === X_REPLY_ACTION && !xRecipientId.safeParse(fields.recipient).success) {
    return { error: 'Enter x: followed by the author’s numeric X user ID.' };
  }
  const result = await recordConsent({ ...fields, actor, granted: outcome === 'grant' });
  revalidatePath(`/agents/${fields.agentId}`);
  return result;
}

export async function saveChannelGrant(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({ agentId: z.uuid(), type: z.string().max(80), enabled: z.enum(['true', 'false']) })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: 'Choose a valid channel action.' };
  const { agentId, type, enabled } = parsed.data;
  const result = await persistChannelGrant(actor, agentId, type, enabled === 'true');
  revalidatePath(`/agents/${agentId}`);
  return result;
}

export async function saveFeedGrant(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({ agentId: z.uuid(), enabled: z.enum(['true', 'false']) })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: 'Choose a valid feed permission.' };
  const { agentId, enabled } = parsed.data;
  const result = await persistFeedGrant(actor, agentId, enabled === 'true');
  revalidatePath(`/agents/${agentId}`);
  return result;
}

export async function saveBrowserTaskGrant(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({ agentId: z.uuid(), enabled: z.enum(['true', 'false']) })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: 'Choose a valid browsing permission.' };
  const { agentId, enabled } = parsed.data;
  const result = await persistBrowserTaskGrant(actor, agentId, enabled === 'true');
  revalidatePath(`/agents/${agentId}`);
  return result;
}

export async function saveConsentRequirements(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const agentId = z.uuid().parse(form.get('agentId'));
  const tools = z
    .array(consentScope)
    .max(consentScope.options.length)
    .safeParse(form.getAll('tool'));
  if (!tools.success) return { error: 'Choose valid action types.' };
  const result = await persistConsentRequirements(actor, agentId, [...new Set(tools.data)]);
  revalidatePath(`/agents/${agentId}`);
  return result;
}

export async function reviewProposal(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({
      agentId: z.uuid(),
      intentId: z.uuid(),
      decision: z.enum(['approved', 'rejected']),
      draft: z.string().max(8000).optional(),
      note: z.string().max(1000).optional(),
    })
    .safeParse({
      agentId: form.get('agentId'),
      intentId: form.get('intentId'),
      decision: form.get('decision'),
      draft: typeof form.get('draft') === 'string' ? form.get('draft') : undefined,
      note: typeof form.get('note') === 'string' ? form.get('note') : undefined,
    });
  if (!parsed.success) return { error: 'Choose a valid proposal and decision.' };
  const { agentId, intentId, decision, draft, note } = parsed.data;
  const editedPayload =
    decision === 'approved' && draft !== undefined
      ? { draft: draft.length ? draft : null }
      : undefined;
  const result = await reviewProposedAction(actor, agentId, intentId, decision, {
    editedPayload,
    note: note ?? null,
  });
  revalidatePath(`/agents/${agentId}`);
  revalidatePath('/approvals');
  revalidatePath('/people/introductions');
  revalidatePath('/people/introductions/[id]', 'page');
  return result;
}

export async function reviewProposalsBulk(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const decision = z.enum(['approved', 'rejected']).safeParse(form.get('decision'));
  if (!decision.success) return { error: 'Choose approve or reject.' };
  const raw = form.getAll('selection');
  const items: { agentId: string; intentId: string }[] = [];
  for (const value of raw) {
    if (typeof value !== 'string') return { error: 'Select valid proposals.' };
    const [agentId, intentId] = value.split(':');
    const parsed = z
      .object({ agentId: z.uuid(), intentId: z.uuid() })
      .safeParse({ agentId, intentId });
    if (!parsed.success) return { error: 'Select valid proposals.' };
    items.push(parsed.data);
  }
  const result = await reviewProposedActionsBulk(actor, items, decision.data);
  revalidatePath('/approvals');
  revalidatePath('/people/introductions');
  revalidatePath('/people/introductions/[id]', 'page');
  for (const item of items) revalidatePath(`/agents/${item.agentId}`);
  return result;
}
