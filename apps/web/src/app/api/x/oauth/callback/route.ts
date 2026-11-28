import { NextResponse } from 'next/server';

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
  const query = new URLSearchParams({
    tab: 'access',
    access: 'approvals',
    xConnection: result.status,
  });
  const target = `/agents/${encodeURIComponent(result.agentId)}?${query}`.replaceAll('&', '&amp;');
  // Commit an Orbit document first so the next navigation can carry the Strict session cookie.
  return new NextResponse(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Return to Orbit</title><meta http-equiv="refresh" content="0;url=${target}">
</head><body><a href="${target}">Return to Orbit</a></body></html>`,
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      },
    },
  );
}
