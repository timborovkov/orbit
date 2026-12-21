import {
  basicClientId,
  formParameters,
  oauthError,
  oauthJson,
  oauthPreflight,
} from '@/lib/server/oauth/http';
import { revokeOAuthToken } from '@/lib/server/oauth/tokens';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Token revocation (RFC 7009): 200 whether or not the token was known. */
export async function POST(request: Request) {
  const params = await formParameters(request);
  if (!params)
    return oauthError('invalid_request', 'Send an application/x-www-form-urlencoded body.');
  const token = params.get('token');
  if (!token) return oauthError('invalid_request', 'token is required.');
  await revokeOAuthToken(
    token,
    params.get('client_id') ?? basicClientId(request.headers.get('authorization')),
  );
  return oauthJson({});
}

export const OPTIONS = oauthPreflight;
