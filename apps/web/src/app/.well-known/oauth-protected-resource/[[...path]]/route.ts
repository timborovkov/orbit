import { env } from '@/lib/env';
import { protectedResourceMetadata } from '@/lib/oauth';
import { oauthJson, oauthPreflight } from '@/lib/server/oauth/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** RFC 9728 metadata at the root and path-suffixed for the MCP endpoint. */
export async function GET(_request: Request, context: { params: Promise<{ path?: string[] }> }) {
  const path = (await context.params).path ?? [];
  if (path.length && path.join('/') !== 'api/mcp') return oauthJson({ error: 'Not found' }, 404);
  return oauthJson(protectedResourceMetadata(env().APP_URL), 200, {
    'Cache-Control': 'public, max-age=300',
  });
}

export const OPTIONS = oauthPreflight;
