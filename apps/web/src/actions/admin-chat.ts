'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { queueAdminQuestion, reviewChatProposal } from '@/lib/server/admin-chat';

export async function sendAdminQuestion(
  _previous: { question: string; error: string },
  form: FormData,
) {
  await checkOrigin();
  const actor = await requireAdmin();
  const data = z
    .object({
      agentId: z.uuid(),
      runId: z.uuid().optional(),
      question: z.string().trim().min(1).max(4000),
      lastTurn: z.union([z.uuid(), z.literal('')]),
    })
    .safeParse(Object.fromEntries(form));
  if (!data.success) {
    const input = form.get('question');
    return {
      question: typeof input === 'string' ? input.slice(0, 4000) : '',
      error: 'Enter a question with 1–4,000 characters.',
    };
  }
  const { agentId, question, lastTurn, runId } = data.data;
  try {
    const result = await queueAdminQuestion(actor, agentId, question, lastTurn || null, runId);
    revalidatePath(`/agents/${agentId}/chat`);
    if ('error' in result)
      return { question, error: result.notice ?? result.error ?? 'Could not queue this question.' };
    return { question: '', error: '' };
  } catch {
    return {
      question,
      error: 'Could not confirm delivery. Check the conversation before sending again.',
    };
  }
}

export async function reviewChatConfig(_previous: string, form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const data = z
    .object({ agentId: z.uuid(), turnId: z.uuid(), decision: z.enum(['approve', 'dismiss']) })
    .safeParse(Object.fromEntries(form));
  if (!data.success) return 'Invalid configuration review.';
  const { agentId, turnId, decision } = data.data;
  try {
    const result = await reviewChatProposal(actor, agentId, turnId, decision);
    revalidatePath(`/agents/${agentId}/chat`);
    if ('message' in result && decision === 'approve') {
      revalidatePath(`/agents/${agentId}`);
      revalidatePath('/agents');
      revalidatePath('/');
    }
    return result.error ?? '';
  } catch {
    return 'Could not confirm the review. Reload the chat to check its status.';
  }
}
