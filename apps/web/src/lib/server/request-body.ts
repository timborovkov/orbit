import 'server-only';

/**
 * Largest JSON body the management API reads: a 10 MB knowledge document plus
 * JSON escaping, the same allowance as Server Actions.
 */
const MANAGEMENT_BODY_MAX_BYTES = 12 * 1024 * 1024;

/**
 * Reads a request body as UTF-8 text, or null once it passes `maxBytes`.
 * Route handlers have no body limit of their own, so a declared or streamed
 * body over the cap is refused without buffering the rest.
 */
export async function readLimitedText(request: Request, maxBytes = MANAGEMENT_BODY_MAX_BYTES) {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
