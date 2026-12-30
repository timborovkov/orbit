import { z } from 'zod';

import { checkOrigin, getAdminEmail } from '@/lib/auth';
import { sendAdminMessage } from '@/lib/server/admin-chat';

const messageSchema = z.strictObject({
  id: z.uuid(),
  text: z.string().trim().min(1).max(16_100),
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
  const message = messageSchema.safeParse(await request.json().catch(() => null));
  if (!message.success) return new Response('Invalid chat request.', { status: 400 });
  const sent = await sendAdminMessage(actor, id, message.data);
  return 'error' in sent ? new Response(sent.error, { status: 409 }) : Response.json(sent);
}
