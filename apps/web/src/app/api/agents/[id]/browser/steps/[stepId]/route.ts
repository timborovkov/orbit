import { z } from 'zod';

import { getAdminEmail } from '@/lib/auth';
import { browserStepScreenshot } from '@/lib/server/browser-queries';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string; stepId: string }> },
) {
  if (!(await getAdminEmail())) return new Response('Unauthorized', { status: 401 });
  const { id, stepId } = await context.params;
  if (!z.uuid().safeParse(id).success || !z.uuid().safeParse(stepId).success)
    return new Response(null, { status: 404 });
  const body = await browserStepScreenshot(id, stepId);
  if (!body) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(body), {
    headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=300' },
  });
}
