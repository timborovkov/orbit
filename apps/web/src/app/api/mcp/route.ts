import { authenticateBearer } from '@/lib/server/api-tokens';
import { createMcpHandler } from '@/lib/server/mcp/handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handler = createMcpHandler(authenticateBearer);

export const POST = handler;
export const GET = handler;
export const DELETE = handler;
