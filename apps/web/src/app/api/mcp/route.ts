import { env } from '@/lib/env';
import { mcpResourceMetadataUrl } from '@/lib/oauth';
import { createMcpHandler } from '@/lib/server/mcp/handler';
import { authenticateManagementBearer } from '@/lib/server/oauth/grants';
import { operations } from '@/lib/server/operations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handler = createMcpHandler(authenticateManagementBearer, operations, () =>
  mcpResourceMetadataUrl(env().APP_URL),
);

export const POST = handler;
export const GET = handler;
export const DELETE = handler;
