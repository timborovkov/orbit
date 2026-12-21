import 'server-only';

// OAuth endpoints serve browser-based clients from any origin. They never use
// cookies, so a wildcard origin without credentials is safe.
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version',
  'Access-Control-Max-Age': '86400',
};

export function oauthJson(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, {
    status,
    headers: { ...cors, 'Cache-Control': 'no-store', Pragma: 'no-cache', ...headers },
  });
}

/** An RFC 6749 §5.2 error body. */
export function oauthError(error: string, description: string, status = 400) {
  return oauthJson(
    { error, error_description: description },
    status,
    status === 401 ? { 'WWW-Authenticate': 'Basic realm="Orbit"' } : {},
  );
}

export function oauthPreflight() {
  return new Response(null, { status: 204, headers: cors });
}

/** Form parameters from an `application/x-www-form-urlencoded` body, or null. */
export async function formParameters(request: Request) {
  const type = request.headers.get('content-type') ?? '';
  if (!type.toLowerCase().startsWith('application/x-www-form-urlencoded')) return null;
  return new URLSearchParams(await request.text());
}

/** The client ID from HTTP Basic credentials some public clients send. */
export function basicClientId(header: string | null) {
  const match = /^Basic[ \t]+([A-Za-z0-9+/=]+)$/i.exec(header ?? '');
  if (!match?.[1]) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  const name = colon === -1 ? decoded : decoded.slice(0, colon);
  try {
    return decodeURIComponent(name) || null;
  } catch {
    return null;
  }
}
