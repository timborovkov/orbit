import { env } from '@/lib/env';
import { operations } from '@/lib/server/operations';
import { openApiDocument } from '@/lib/server/rest/openapi';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Public: the document lists operations and scopes, never data. */
export function GET() {
  return Response.json(openApiDocument(operations, env().APP_URL));
}
