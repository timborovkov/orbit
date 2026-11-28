import { NextResponse } from 'next/server';

import { env } from '@/lib/env';
import { finishXOAuth, getXOAuthCallbackAdmin } from '@/lib/server/x-reply-connection';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const state = searchParams.get('state');
  const code = searchParams.get('code');
  if (!state || !/^[\w-]{43}$/.test(state) || (code && code.length > 4096)) {
    return new NextResponse('Invalid X authorization callback.', { status: 400 });
  }
  const admin = await getXOAuthCallbackAdmin(state);
  const result = admin && (await finishXOAuth(admin.actor, admin.binding, state, code));
  if (!result) return new NextResponse('Expired or invalid X authorization.', { status: 400 });
  const url = new URL(`/agents/${result.agentId}`, env().APP_URL);
  url.searchParams.set('tab', 'access');
  url.searchParams.set('access', 'approvals');
  url.searchParams.set('xConnection', result.status);
  const response = NextResponse.redirect(url);
  response.headers.set('Referrer-Policy', 'no-referrer');
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
