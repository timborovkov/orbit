import { createUIMessageStream, createUIMessageStreamResponse } from 'ai';
import { z } from 'zod';

import type { AdminChatMessage } from '@/lib/admin-chat-message';
import { checkOrigin, getAdminEmail } from '@/lib/auth';
import { watchSimulationRunWithLookup } from '@/lib/runtime/simulation-watch';
import { getAdminReplyProgress, queueAdminQuestion } from '@/lib/server/admin-chat';

export const maxDuration = 180;

const questionSchema = z.strictObject({
  question: z.string().trim().min(1).max(4000),
  lastTurn: z.uuid().nullable(),
  runId: z.uuid().optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await checkOrigin();
  } catch {
    return new Response('Invalid request origin', { status: 403 });
  }
  const actor = await getAdminEmail();
  if (!actor) return new Response('Unauthorized', { status: 401 });
  const { id } = await context.params;
  if (!z.uuid().safeParse(id).success) return new Response('Not found', { status: 404 });
  const data = questionSchema.safeParse(await request.json().catch(() => null));
  if (!data.success) return new Response('Invalid chat request.', { status: 400 });
  const { question, lastTurn, runId } = data.data;
  const queued = await queueAdminQuestion(actor, id, question, lastTurn, runId).catch(() => null);
  if (!queued)
    return new Response(
      'Could not confirm delivery. Check the conversation before sending again.',
      { status: 503 },
    );
  if (!queued.runId) return new Response(queued.notice ?? queued.error, { status: 409 });

  const turnId = queued.runId;
  const stream = createUIMessageStream<AdminChatMessage>({
    execute: async ({ writer }) => {
      writer.write({ type: 'start', messageId: turnId });
      let previous: { status: string; text: string } = { status: 'queued', text: '' };
      writer.write({ type: 'data-reply', id: turnId, data: previous });
      for await (const reply of watchSimulationRunWithLookup(
        (key) => getAdminReplyProgress(id, actor, key),
        turnId,
        { signal: request.signal },
      )) {
        if (!reply) throw new Error('Turn unavailable');
        if (reply.status !== previous.status || reply.text !== previous.text) {
          writer.write({ type: 'data-reply', id: turnId, data: reply });
          previous = reply;
        }
      }
      writer.write({ type: 'finish' });
    },
    onError: () => 'Lost the live connection. Check the saved conversation for the latest reply.',
  });
  return createUIMessageStreamResponse({ stream });
}
