'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { introductionDecision, peopleGrant } from '@/lib/runtime/introductions/types';
import {
  dismissIntroduction,
  persistPeopleGrant,
  recordIntroductionConsent,
} from '@/lib/server/introduction-mutations';
import { persistIntroductionRecipient } from '@/lib/server/introduction-recipient-mutations';

export async function saveIntroductionRecipient(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const agentId = z.uuid().safeParse(form.get('agentId'));
  const value = form.get('recipient');
  if (!agentId.success || typeof value !== 'string')
    return { error: 'Choose a person and confirmed email.' };
  const selection = z.tuple([z.uuid(), z.uuid(), z.uuid()]).safeParse(value.split(':'));
  if (value !== 'remove' && !selection.success)
    return { error: 'Choose a person and confirmed email.' };
  const result = await persistIntroductionRecipient(
    actor,
    agentId.data,
    selection.success
      ? {
          personId: selection.data[0],
          identityId: selection.data[1],
          confirmationId: selection.data[2],
        }
      : null,
  );
  if (!result.error) {
    revalidatePath(`/agents/${agentId.data}`);
    revalidatePath('/people/introductions/[id]', 'page');
    revalidatePath('/approvals');
  }
  return result;
}

export async function savePeopleGrant(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({
      agentId: z.uuid(),
      type: peopleGrant,
      enabled: z.enum(['true', 'false']),
    })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: 'Choose a valid People permission.' };
  const { agentId, type, enabled } = parsed.data;
  const result = await persistPeopleGrant(actor, agentId, type, enabled === 'true');
  revalidatePath(`/agents/${agentId}`);
  return result;
}

export async function dismissIntroductionProposal(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const id = z.uuid().safeParse(form.get('introductionId'));
  if (!id.success) return { error: 'Choose a valid introduction.' };
  const result = await dismissIntroduction(actor, id.data);
  if (!result.error) {
    revalidatePath('/people/introductions');
    revalidatePath(`/people/introductions/${id.data}`);
    revalidatePath('/approvals');
    revalidatePath('/agents/[id]', 'page');
  }
  return result;
}

export async function saveIntroductionConsent(form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const parsed = z
    .object({
      introductionId: z.uuid(),
      personId: z.uuid(),
      decision: introductionDecision,
      evidence: z.string().trim().min(1).max(1000),
      disclosureDigest: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) return { error: 'Choose a decision and enter an evidence reference.' };
  const result = await recordIntroductionConsent({ actor, ...parsed.data });
  revalidatePath('/people/introductions');
  revalidatePath(`/people/introductions/${parsed.data.introductionId}`);
  revalidatePath('/approvals');
  return result;
}
