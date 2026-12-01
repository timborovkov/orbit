import { expect, test } from 'bun:test';

import { fetchXFeedPage } from '@/lib/runtime/feeds/x';

test('scrolls the connected X account timeline and stops after the final page', async () => {
  const signal = new AbortController().signal;
  const pages = [
    {
      data: [{ id: '42', author_id: '2', text: 'first' }],
      meta: { result_count: 1, next_token: 'older' },
    },
    { meta: { result_count: 0 } },
  ];
  const cursors: (string | null)[] = [];
  const request = async (url: URL, init: RequestInit) => {
    expect(url.pathname).toBe('/2/users/123/timelines/reverse_chronological');
    expect(url.searchParams.get('tweet.fields')).toContain('referenced_tweets');
    expect(url.searchParams.get('tweet.fields')).toContain('public_metrics');
    expect(url.searchParams.get('expansions')).toBe(
      'author_id,referenced_tweets.id,referenced_tweets.id.author_id',
    );
    expect(url.searchParams.get('user.fields')).toContain('public_metrics');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer fixture');
    cursors.push(url.searchParams.get('pagination_token'));
    return Response.json(pages.shift());
  };
  const first = await fetchXFeedPage('123', 'fixture', undefined, signal, request);
  expect(first.posts).toMatchObject([
    { id: '42', authorId: '2', text: 'first', url: 'https://x.com/i/status/42' },
  ]);
  expect(first.nextCursor).toBe('older');
  expect(await fetchXFeedPage('123', 'fixture', first.nextCursor!, signal, request)).toEqual({
    posts: [],
    nextCursor: null,
  });
  expect(cursors).toEqual([null, 'older']);
});

test('provider errors and incomplete pages cannot look like the end of the feed', async () => {
  for (const response of [
    new Response('private upstream detail', { status: 403 }),
    new Response('', { status: 429 }),
    Response.json({ meta: { result_count: 1 } }),
  ]) {
    await expect(
      fetchXFeedPage(
        '123',
        'fixture',
        undefined,
        new AbortController().signal,
        async () => response,
      ),
    ).rejects.toThrow();
  }
});
