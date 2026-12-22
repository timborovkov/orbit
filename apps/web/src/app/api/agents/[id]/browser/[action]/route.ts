import { z } from 'zod';

import { checkOrigin, getAdminEmail } from '@/lib/auth';
import { takeoverInputSchema, takeoverStartSchema } from '@/lib/browser/takeover';
import { db } from '@/lib/db';
import { audit } from '@/lib/schema';
import { workerBrowserLive } from '@/lib/server/browser-live';

export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string; action: string }> };

async function authorize(context: Context, mutating: boolean) {
  if (mutating) {
    try {
      await checkOrigin();
    } catch {
      return { response: new Response('Invalid request origin', { status: 403 }) };
    }
  }
  const actor = await getAdminEmail();
  if (!actor) return { response: new Response('Unauthorized', { status: 401 }) };
  const { id, action } = await context.params;
  if (!z.uuid().safeParse(id).success) return { response: new Response(null, { status: 404 }) };
  return { actor, agentId: id, action };
}

async function relay(response: Response | null) {
  if (!response) return Response.json({ error: 'Live view is not configured.' }, { status: 503 });
  const type = response.headers.get('content-type');
  return new Response(response.status === 204 ? null : await response.arrayBuffer(), {
    status: response.status,
    headers: { 'cache-control': 'no-store', ...(type && { 'content-type': type }) },
  });
}

function unreachable() {
  return Response.json({ error: 'The worker’s live view is unreachable.' }, { status: 502 });
}

export async function GET(request: Request, context: Context) {
  const auth = await authorize(context, false);
  if ('response' in auth) return auth.response;
  if (auth.action !== 'stream') return new Response(null, { status: 404 });
  const response = await workerBrowserLive(auth.agentId, 'stream', {
    signal: request.signal,
  }).catch(() => undefined);
  if (response === undefined) return unreachable();
  if (!response?.ok) return relay(response);
  // `no-transform` keeps compression from holding frames back.
  return new Response(response.body, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store, no-transform' },
  });
}

export async function POST(request: Request, context: Context) {
  const auth = await authorize(context, true);
  if ('response' in auth) return auth.response;
  const body: unknown = await request.json().catch(() => null);
  if (auth.action === 'takeover') {
    // The worker resolves the site against this agent's own sites and refuses any other.
    const site = takeoverStartSchema.pick({ site: true }).safeParse(body);
    if (!site.success) return new Response(null, { status: 400 });
    const response = await workerBrowserLive(auth.agentId, 'takeover', {
      method: 'POST',
      body: { site: site.data.site, admin: auth.actor },
    }).catch(() => undefined);
    if (response === undefined) return unreachable();
    if (response?.ok)
      await db()
        .insert(audit)
        .values({
          actor: auth.actor,
          action: `Took over the ${site.data.site} browser of agent ${auth.agentId}`,
        });
    return relay(response);
  }
  if (auth.action === 'input') {
    const input = takeoverInputSchema.safeParse(body);
    if (!input.success) return new Response(null, { status: 400 });
    const response = await workerBrowserLive(auth.agentId, 'takeover/input', {
      method: 'POST',
      body: input.data,
    }).catch(() => undefined);
    return response === undefined ? unreachable() : relay(response);
  }
  return new Response(null, { status: 404 });
}

export async function DELETE(_request: Request, context: Context) {
  const auth = await authorize(context, true);
  if ('response' in auth) return auth.response;
  if (auth.action !== 'takeover') return new Response(null, { status: 404 });
  const response = await workerBrowserLive(auth.agentId, 'takeover', { method: 'DELETE' }).catch(
    () => undefined,
  );
  if (response === undefined) return unreachable();
  if (response?.ok)
    await db()
      .insert(audit)
      .values({ actor: auth.actor, action: `Handed back the browser of agent ${auth.agentId}` });
  return relay(response);
}
