import { xFailure } from '@/lib/runtime/x/credits';
import { dmOptOut } from '@/lib/runtime/x/dm/input';
import { dmPage } from '@/lib/runtime/x/dm/provider';
import { XReadLimitError } from '@/lib/runtime/x/reads';
import { xRetryAt } from '@/lib/runtime/x/reply-provider';

/** Look up the original inbound interaction and intervening messages before writing.
 * Read failures are safe to retry; an uncertain write is handled separately. */
export async function inspectDmThread(
  token: string,
  conversation: string,
  peer: string,
  eventId: string,
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
) {
  const url = new URL('https://api.x.com/2/dm_conversations/' + conversation + '/dm_events');
  url.search = new URLSearchParams({
    event_types: 'MessageCreate',
    max_results: '20',
    'dm_event.fields': 'created_at,sender_id,dm_conversation_id',
  }).toString();
  for (let pageNumber = 0; pageNumber < 5; pageNumber++) {
    const response = await fetchImpl(url, {
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'error',
      signal,
    }).catch((error: unknown) => (error instanceof XReadLimitError ? error : null));
    if (response instanceof XReadLimitError)
      return {
        ok: false as const,
        retryable: true,
        retryAt: response.renewsAt,
        error: response.message,
      };
    const page = response?.ok ? dmPage.safeParse(await response.json().catch(() => null)) : null;
    if (!page?.success)
      return {
        ok: false as const,
        retryable:
          !response ||
          response.ok ||
          response.status === 408 ||
          response.status === 429 ||
          response.status >= 500,
        retryAt: response ? xRetryAt(response) : undefined,
        error: xFailure(response?.status, 'X could not verify the original DM conversation.'),
      };
    for (const event of page.data.data) {
      if (event.dm_conversation_id !== conversation)
        return {
          ok: false as const,
          retryable: false,
          error: 'X returned a different conversation.',
        };
      if (event.sender_id === peer && event.text && dmOptOut(event.text))
        return {
          ok: false as const,
          retryable: false,
          optOut: event.id,
          error: 'The recipient opted out of X DMs.',
        };
      if (
        event.id === eventId &&
        event.sender_id === peer &&
        event.event_type === 'MessageCreate' &&
        event.text?.trim()
      )
        return { ok: true as const };
    }
    if (!page.data.meta.next_token) break;
    url.searchParams.set('pagination_token', page.data.meta.next_token);
  }
  return {
    ok: false as const,
    retryable: false,
    error: 'The triggering DM is outside the verified conversation history.',
  };
}
