import { z } from 'zod';

import { xFailure } from '@/lib/runtime/x/credits';
import { xPostId } from '@/lib/runtime/x/reply-input';
import { xRetryAt } from '@/lib/runtime/x/reply-provider';

const event = z.object({
  id: xPostId,
  event_type: z.string(),
  dm_conversation_id: z.string(),
  sender_id: xPostId,
  created_at: z.iso.datetime({ offset: true }),
  text: z.string().max(20000).optional(),
});
export const dmPage = z.object({
  data: z.array(event).max(100).default([]),
  errors: z.array(z.unknown()).max(0).optional(),
  includes: z
    .object({ users: z.array(z.object({ id: xPostId, username: z.string().max(50) })).optional() })
    .optional(),
  meta: z.object({ next_token: z.string().max(2048).optional() }),
});

export async function sendDm(
  token: string,
  conversation: string,
  text: string,
  signal: AbortSignal,
  fetchImpl: (input: URL | string, init: RequestInit) => Promise<Response> = fetch,
) {
  const response = await fetchImpl(
    'https://api.x.com/2/dm_conversations/' + conversation + '/messages',
    {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    },
  );
  if (response.status >= 500 || response.status === 408) throw new Error('Unconfirmed X delivery.');
  if (!response.ok)
    return {
      ok: false as const,
      retryable: response.status === 429,
      retryAt: xRetryAt(response),
      error: xFailure(response.status, 'X rejected the DM (HTTP ' + response.status + ').'),
      raw: { status: response.status },
    };
  const result = z
    .object({
      data: z.object({ dm_event_id: xPostId, dm_conversation_id: z.literal(conversation) }),
    })
    .parse(await response.json());
  return {
    ok: true as const,
    id: result.data.dm_event_id,
    raw: { eventId: result.data.dm_event_id },
  };
}
