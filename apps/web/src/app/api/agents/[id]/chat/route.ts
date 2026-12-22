import { z } from 'zod';

import { checkOrigin, getAdminEmail } from '@/lib/auth';
import { messageTestSession, startTestSession } from '@/lib/server/sessions';

const message = {
  id: z.uuid(),
  text: z.string().trim().min(1).max(16_200),
  from: z.enum(['administrator', 'external']),
};
/** A first message names the version to try; a later one the try it belongs to. */
const bodySchema = z.union([
  z.strictObject({ ...message, configurationId: z.uuid() }),
  z.strictObject({ ...message, sessionId: z.uuid() }),
]);

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await checkOrigin();
  } catch {
    return new Response('Invalid request origin', { status: 403 });
  }
  const actor = await getAdminEmail();
  if (!actor) return new Response('Unauthorized', { status: 401 });
  const { id: agentId } = await context.params;
  if (!z.uuid().safeParse(agentId).success) return new Response('Not found', { status: 404 });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response('Invalid chat request.', { status: 400 });
  const { data } = parsed;
  const sent =
    'sessionId' in data
      ? {
          ...(await messageTestSession(agentId, data.sessionId, data)),
          sessionId: data.sessionId,
        }
      : await startTestSession(actor, agentId, data.configurationId, data);
  if ('error' in sent) return new Response(sent.error, { status: 409 });
  return Response.json({ sessionId: sent.sessionId });
}
