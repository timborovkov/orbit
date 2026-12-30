import { expect, test } from 'bun:test';

import { tregWebClient } from '@/lib/runtime/research/treg';
import { TregNotFoundError } from '@/lib/runtime/treg/client';

const signal = new AbortController().signal;
const asked = 'https://example.com/start';
const usage = { ceiling: null, onCost: async () => {} };

function client(output: unknown) {
  const requests: { url: string; body: unknown }[] = [];
  const provider = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), body: JSON.parse(String(init?.body)) as unknown });
    return Response.json({ output });
  }, fetch);
  return { web: tregWebClient('fixture-key', 'intent', usage, provider), requests };
}

// One row for each way the providers behind treg.web.extract name what they read.
test.each([
  [{ final_url: 'https://example.com/end', markdown: 'Page' }, 'https://example.com/end'],
  [{ url: 'https://example.com/end', title: 'T', raw_content: 'Page' }, 'https://example.com/end'],
  [{ url: asked, final_url: 'https://example.com/end', text: 'Page' }, 'https://example.com/end'],
  [{ url: asked, full_content: 'Page', excerpts: ['Part'] }, asked],
  [{ link: 'https://example.com/end', content: 'Page' }, 'https://example.com/end'],
  [{ url: asked, markdown: { success: true, data: 'Page' }, metadata: { title: 'T' } }, asked],
  [
    { url: asked, result: { markdown_content: 'Page', page_metadata: { status_code: 200 } } },
    asked,
  ],
  [{ results: { markdown: { data: ['Page'] } } }, asked],
  [
    { data: { markdown: 'Page', metadata: { sourceURL: 'https://example.com/end' } } },
    'https://example.com/end',
  ],
  [{ markdown: 'Page', cache: 'archive' }, asked],
])('reads the page whatever the provider calls it: %j', async (row, url) => {
  const { web, requests } = client({ pages: [row], count: 1 });
  expect(await web.read(new URL(asked), signal)).toMatchObject({ url, content: 'Page' });
  expect(requests).toEqual([
    { url: 'https://treg.to/call/treg.web.extract:free', body: { url: asked } },
  ]);
});

test.each([
  { pages: [] },
  { pages: [{ url: asked, markdown: ' ' }] },
  { pages: [{ data: { markdown: 'Not found', metadata: { statusCode: 404 } } }] },
  { rows: [] },
])('a page without readable text is a failure, so another provider can try: %j', async (output) => {
  await expect(client(output).web.read(new URL(asked), signal)).rejects.toThrow();
});

test('search keeps the order, the limit and public pages only', async () => {
  const { web } = client({
    results: [
      { title: 'One', url: 'https://example.com/1', snippet: 'First fixture-key' },
      { title: 'Private', url: 'http://127.0.0.1/admin', snippet: 'Hidden' },
      { name: 'Two', link: 'https://example.com/2', excerpts: ['a', 'b'] },
      { title: 'Three', pageUrl: 'https://example.com/3', content: 'Third' },
    ],
  });
  expect(await web.search('topic', 2, signal)).toEqual([
    { url: 'https://example.com/1', title: 'One', excerpt: 'First [redacted]', rank: 1 },
    { url: 'https://example.com/2', title: 'Two', excerpt: 'a\n\nb', rank: 2 },
  ]);
  expect(await client({ results: [] }).web.search('topic', 2, signal)).toEqual([]);
  await expect(client({ results: [{ odd: 1 }] }).web.search('topic', 2, signal)).rejects.toThrow();
});

test('a page that does not exist is told apart from a failure', async () => {
  const provider = Object.assign(
    async () =>
      new Response('{}', { status: 404, headers: { 'X-Treg-Error-Code': 'route_not_found' } }),
    fetch,
  );
  const web = tregWebClient('fixture-key', 'intent', usage, provider);
  await expect(web.read(new URL(asked), signal)).rejects.toBeInstanceOf(TregNotFoundError);
});
