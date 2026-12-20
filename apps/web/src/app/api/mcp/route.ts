import { createMcpHandler } from '@/lib/server/mcp/handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Until personal API tokens land there is no credential that can authenticate,
// so the endpoint stays off and refuses every request.
const handler = createMcpHandler(() =>
  Promise.resolve({
    ok: false,
    status: 401,
    reason: 'No API credentials are configured for this Orbit instance.',
  }),
);

export const POST = handler;
export const GET = handler;
export const DELETE = handler;
