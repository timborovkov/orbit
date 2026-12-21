import { registerOAuthClient } from '@/lib/server/oauth/clients';
import { oauthError, oauthJson, oauthPreflight } from '@/lib/server/oauth/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Dynamic Client Registration (RFC 7591), public clients only. */
export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => undefined);
  const result = await registerOAuthClient(body);
  if (!result.ok) return oauthError(result.error, result.description, result.status);
  return oauthJson(result.client, 201);
}

export const OPTIONS = oauthPreflight;
