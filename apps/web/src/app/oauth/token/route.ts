import {
  basicClientId,
  formParameters,
  oauthError,
  oauthJson,
  oauthPreflight,
} from '@/lib/server/oauth/http';
import { handleTokenRequest } from '@/lib/server/oauth/tokens';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const params = await formParameters(request);
  if (!params)
    return oauthError('invalid_request', 'Send an application/x-www-form-urlencoded body.');
  const result = await handleTokenRequest(
    params,
    basicClientId(request.headers.get('authorization')),
  );
  if (!result.ok) return oauthError(result.error, result.description, result.status);
  return oauthJson(result.body);
}

export const OPTIONS = oauthPreflight;
