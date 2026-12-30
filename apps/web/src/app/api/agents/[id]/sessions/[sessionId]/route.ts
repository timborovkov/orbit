import { z } from 'zod';

import { checkOrigin, getAdminEmail } from '@/lib/auth';
import { getSessionView } from '@/lib/server/session-queries';
import { stopTestSession } from '@/lib/server/sessions';

type Context = { params: Promise<{ id: string; sessionId: string }> };

async function ids({ params }: Context) {
  return z.object({ id: z.uuid(), sessionId: z.uuid() }).safeParse(await params).data;
}

/** What a page that shows a session asks for while the agent works. */
export async function GET(request: Request, context: Context) {
  if (!(await getAdminEmail())) return new Response('Unauthorized', { status: 401 });
  const found = await ids(context);
  const from = z.coerce
    .number()
    .int()
    .min(1)
    .safeParse(new URL(request.url).searchParams.get('from') ?? undefined).data;
  const view = found && (await getSessionView(found.sessionId, { from }));
  if (view?.agentId !== found?.id || !view) return new Response('Not found', { status: 404 });
  return Response.json(view, { headers: { 'cache-control': 'no-store' } });
}

/** Stop a try that is still working or means to wake up later. */
export async function DELETE(_request: Request, context: Context) {
  try {
    await checkOrigin();
  } catch {
    return new Response('Invalid request origin', { status: 403 });
  }
  if (!(await getAdminEmail())) return new Response('Unauthorized', { status: 401 });
  const found = await ids(context);
  if (!found || !(await stopTestSession(found.id, found.sessionId)))
    return new Response('Not found', { status: 404 });
  return new Response(null, { status: 204 });
}
