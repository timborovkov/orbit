import { authenticateBearer } from '@/lib/server/api-tokens';
import { operations } from '@/lib/server/operations';
import { createRestHandler } from '@/lib/server/rest/handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Personal API tokens only: OAuth access tokens are issued for the MCP endpoint
// (RFC 8707 resource) and must not be accepted by another resource.
const handler = createRestHandler(authenticateBearer, operations);

export const GET = handler;
export const POST = handler;
export const PUT = handler;
export const PATCH = handler;
export const DELETE = handler;
