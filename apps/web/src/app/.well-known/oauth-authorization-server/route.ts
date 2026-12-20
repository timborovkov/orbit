import { env } from '@/lib/env';
import { authorizationServerMetadata } from '@/lib/oauth';
import { oauthJson, oauthPreflight } from '@/lib/server/oauth/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** RFC 8414 authorization server metadata. */
export function GET() {
  return oauthJson(authorizationServerMetadata(env().APP_URL), 200, {
    'Cache-Control': 'public, max-age=300',
  });
}

export const OPTIONS = oauthPreflight;
