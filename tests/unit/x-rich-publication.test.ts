import { expect, test } from 'bun:test';

import { postMedia } from '@/lib/runtime/x/post-media';
import { parsePublication } from '@/lib/runtime/x/publication-input';
import { sendPublication } from '@/lib/runtime/x/rich-publication';

const target = 'https://x.com/i/web/status/123';
const signal = new AbortController().signal;
test('native repost and quote send different provider operations for the same target', async () => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fetchImpl = (async (url, opts) => {
    calls.push({ url: String(url), body: JSON.parse(String(opts?.body)) });
    return Response.json({ data: calls.length === 1 ? { retweeted: true } : { id: '567' } });
  }) as typeof fetch;
  for (const value of ['Repost:\n' + target, 'Quote:\n' + target + '\nA considered take.']) {
    const plan = parsePublication(value, true);
    expect(plan).toBeDefined();
    await sendPublication(plan!, 'test', '99', [], signal, fetchImpl);
  }
  expect(calls[0]).toEqual({
    url: 'https://api.x.com/2/users/99/retweets',
    body: { tweet_id: '123' },
  });
  expect(calls[1].body).toEqual({
    text: 'A considered take.',
    quote_tweet_id: '123',
    made_with_ai: true,
  });
  expect(parsePublication('Repost:\n' + target, false)?.format).toBe('text');
});
test('thread resumes after the confirmed segment and replies to that segment', async () => {
  const thread = parsePublication('Thread:\nFirst\n---\nSecond', true)!;
  const send = (async (_url, opts) => {
    expect(JSON.parse(String(opts?.body))).toEqual({
      text: 'Second',
      reply: { in_reply_to_tweet_id: '21' },
      made_with_ai: true,
    });
    return Response.json({ data: { id: '22' } });
  }) as typeof fetch;
  expect(await sendPublication(thread, 't', '99', ['21'], signal, send)).toMatchObject({
    ok: true,
    id: '22',
    threadSegment: { last: true },
  });
});
test('image posts require alt text and stop before publication when metadata fails', async () => {
  const image = 'https://pbs.twimg.com/media/test.png';
  expect(parsePublication('Image:\n' + image + '\n\nCaption', true)).toBeUndefined();
  const plan = parsePublication('Image:\n' + image + '\nA diagram\nCaption', true)!;
  const calls: string[] = [];
  const send = (async (url, opts) => {
    calls.push(String(url));
    if (calls.length === 1)
      return new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } });
    if (calls.length === 2) return Response.json({ data: { id: '33' } });
    expect(JSON.parse(String(opts?.body))).toEqual({
      id: '33',
      metadata: { alt_text: { text: 'A diagram' } },
    });
    return new Response(null, { status: 403 });
  }) as typeof fetch;
  expect(await sendPublication(plan, 't', '99', [], signal, send)).toMatchObject({ ok: false });
  expect(calls).toHaveLength(3);
});
test('media evidence is scoped to attached photos and records expanded destinations', () => {
  expect(
    postMedia(
      {
        attachments: { media_keys: ['1'] },
        entities: { urls: [{ expanded_url: 'https://example.org/source' }] },
      },
      [
        { media_key: '2', type: 'photo', url: 'https://pbs.twimg.com/media/another' },
        { media_key: '1', type: 'photo', url: 'https://untrusted.example/media/one' },
        { media_key: '1', type: 'photo', url: 'https://pbs.twimg.com/media/one', alt_text: 'One' },
      ],
    ),
  ).toEqual({
    images: [{ url: 'https://pbs.twimg.com/media/one', alt: 'One' }],
    destinations: ['https://example.org/source'],
  });
});

test('Premium long-form is a single native post and a failed upload leaves no public post', async () => {
  const text = 'A substantive paragraph. '.repeat(60).trim();
  const long = parsePublication('Long post:\n' + text, true)!;
  expect(long.format).toBe('long');
  let calls = 0;
  await sendPublication(long, 'test', '99', [], signal, (async (url, init) => {
    calls++;
    expect(String(url)).toBe('https://api.x.com/2/tweets');
    expect(JSON.parse(String(init?.body)).text).toBe(text);
    return Response.json({ data: { id: '12345' } });
  }) as typeof fetch);
  expect(calls).toBe(1);
  const image = parsePublication(
    'Image:\nhttps://pbs.twimg.com/media/test.png\nA chart\nCaption',
    true,
  )!;
  const paths: string[] = [];
  const result = await sendPublication(image, 'test', '99', [], signal, (async (url) => {
    paths.push(String(url));
    return paths.length === 1
      ? new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } })
      : new Response(null, { status: 429 });
  }) as typeof fetch);
  expect(result).toMatchObject({ ok: false, retryable: true });
  expect(paths.at(-1)).toBe('https://api.x.com/2/media/upload');
});
