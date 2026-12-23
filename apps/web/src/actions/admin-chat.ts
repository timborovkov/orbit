'use server';

import { revalidatePath } from 'next/cache';

import { z } from 'zod';

import { checkOrigin, requireAdmin } from '@/lib/auth';
import { reviewChatProposal } from '@/lib/server/admin-chat';

export async function reviewChatConfig(_previous: string, form: FormData) {
  await checkOrigin();
  const actor = await requireAdmin();
  const data = z
    .object({ agentId: z.uuid(), proposalId: z.uuid(), decision: z.enum(['approve', 'dismiss']) })
    .safeParse(Object.fromEntries(form));
  if (!data.success) return 'Invalid configuration review.';
  const { agentId, proposalId, decision } = data.data;
  try {
    const result = await reviewChatProposal(actor, agentId, proposalId, decision);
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
