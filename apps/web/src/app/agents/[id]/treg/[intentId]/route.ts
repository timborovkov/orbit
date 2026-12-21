import { z } from 'zod';

import { tregMediaKey } from '@/lib/server/treg-catalog';
import { getObject } from '@/lib/storage/objects';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; intentId: string }> },
) {
  const input = z.object({ id: z.uuid(), intentId: z.uuid() }).safeParse(await params);
  if (!input.success) return new Response(null, { status: 404 });
  const key = await tregMediaKey(input.data.id, input.data.intentId);
  if (!key) return new Response(null, { status: 404 });
  const file = await getObject(key);
  if (!file) return new Response(null, { status: 404 });
  return new Response(Buffer.from(file.body), {
    headers: {
      'Content-Type': file.contentType ?? 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="treg-result"',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
    },
  });
}
