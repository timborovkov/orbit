import { z } from 'zod';

import { xFailure } from '@/lib/runtime/x/credits';
import type { parsePublication } from '@/lib/runtime/x/publication-input';
import { xPostId } from '@/lib/runtime/x/reply-input';
import { createXPost, xRetryAt } from '@/lib/runtime/x/reply-provider';

type Plan = NonNullable<ReturnType<typeof parsePublication>>;
const limit = 5 * 1024 * 1024;
async function readImage(url: string, signal: AbortSignal, fetchImpl: typeof fetch) {
  const response = await fetchImpl(url, { signal, redirect: 'error' });
  if (
    !response.ok ||
    !/^image\/(jpeg|png|webp)(?:;|$)/i.test(response.headers.get('content-type') ?? '') ||
    Number(response.headers.get('content-length')) > limit
  )
    return;
  const reader = response.body?.getReader();
  if (!reader) return;
  const parts: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.length;
    if (size > limit) {
      await reader.cancel();
      return;
    }
    parts.push(part.value);
  }
  if (size) return Buffer.concat(parts).toString('base64');
}
export async function sendPublication(
  plan: Plan,
  token: string,
  userId: string,
  segments: string[],
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
) {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
  const post = (path: string, data: unknown) =>
    fetchImpl('https://api.x.com/2/' + path, {
      method: 'POST',
      redirect: 'error',
      signal: bounded,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  const rejected = (response: Response, label: string) => ({
    ok: false as const,
    retryable: response.status === 429,
    retryAt: xRetryAt(response),
    error: xFailure(response.status, label + ' (HTTP ' + response.status + ').'),
    raw: { status: response.status },
  });
  switch (plan.format) {
    case 'long':
    case 'text':
      return createXPost(token, plan.text, bounded, fetchImpl);
    case 'quote':
      return createXPost(token, plan.text, bounded, fetchImpl, undefined, {
        quote_tweet_id: plan.id,
      });
    case 'repost': {
      const response = await post('users/' + xPostId.parse(userId) + '/retweets', {
        tweet_id: plan.id,
      });
      if (response.status >= 500 || response.status === 408)
        throw new Error('Repost outcome unconfirmed.');
      if (!response.ok) return rejected(response, 'X rejected this repost');
      z.object({ data: z.object({ retweeted: z.literal(true) }) }).parse(await response.json());
      return {
        ok: true as const,
        id: plan.id,
        raw: { status: response.status, url: 'https://x.com/i/web/status/' + plan.id },
      };
    }
    case 'thread': {
      const text = plan.segments[segments.length];
      if (!text) throw new Error('Invalid thread checkpoint.');
      const outcome = await createXPost(token, text, bounded, fetchImpl, segments.at(-1));
      return outcome.ok
        ? { ...outcome, threadSegment: { last: segments.length + 1 === plan.segments.length } }
        : outcome;
    }
    case 'image': {
      const data = await readImage(plan.url, bounded, fetchImpl);
      if (!data)
        return {
          ok: false as const,
          retryable: false,
          error: 'Image unavailable or unsupported.',
          raw: { status: 422 },
        };
      const upload = await post('media/upload', { media: data, media_category: 'tweet_image' });
      if (!upload.ok) return rejected(upload, 'X rejected the image upload');
      const {
        data: { id },
      } = z.object({ data: z.object({ id: xPostId }) }).parse(await upload.json());
      const metadata = await post('media/metadata', {
        id,
        metadata: { alt_text: { text: plan.alt } },
      });
      if (!metadata.ok) return rejected(metadata, 'X rejected the image alt text');
      return createXPost(token, plan.text, bounded, fetchImpl, undefined, {
        media: { media_ids: [id] },
      });
    }
  }
}
