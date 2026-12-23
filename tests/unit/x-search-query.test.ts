import { expect, test } from 'bun:test';

import { parseConfigForm } from '@/lib/config-form';
import { configSchema } from '@/lib/runtime/config';
import { searchRecentXPosts, type XRecentSearch } from '@/lib/runtime/x/live';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import { optionalXBearerToken } from '@/lib/runtime/x/settings';
import { compareSnowflake } from '@/lib/runtime/x/snowflake';
import { fetchXThreadContext } from '@/lib/runtime/x/thread-context';

const now = new Date('2026-11-28T12:00:00Z');
const snowflakeAt = (time: number) => String(BigInt(time - 1288834974657) << BigInt(22));
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
const recentId = snowflakeAt(now.getTime() - 30 * 60_000);
const reply = {
  id: '105',
  text: 'Matched reply',
  createdAt: now.toISOString(),
  conversationId: '100',
  raw: { referenced_tweets: [{ id: '104', type: 'replied_to' }] },
};

const posting = {
  name: 'John',
  role: 'Sales',
  personality: 'Warm',
  mission: 'Find customers',
  instructions: 'Be helpful',
  engagementCriteria: 'Buying intent',
  models: { defaults: { main: { modelId: 'test/main' }, reading: { modelId: 'test/eval' } } },
};

test('stored search settings of any age still read as suggested searches', () => {
  const empty = configSchema.parse(posting);
  expect(empty).toMatchObject({ xSearchQuery: '', xSearchQueries: [], xDiscoveryPaused: false });
  const legacy = configSchema.parse({ ...posting, xSearchQuery: 'founder SaaS' });
  expect(legacy.xSearchQueries).toEqual(['founder SaaS']);
  const filtered = configSchema.parse({
    ...posting,
    xSearchQueries: ['audit'],
    xDiscoveryMaxPostsPerPoll: 10,
    xDiscoveryFilters: { version: 1, maxPostAgeHours: 2, rules: [] },
  });
  expect(configuredXQueries(filtered)).toEqual([{ query: 'audit', postType: 'both' }]);
  expect(filtered).not.toHaveProperty('xDiscoveryFilters');
});

test('editing searches keeps their age and post type', () => {
  const form = new FormData();
  for (const [key, value] of Object.entries(posting))
    form.set(key, typeof value === 'string' ? value : JSON.stringify(value));
  form.append('xSearchQuery', 'work history');
  form.append('xSearchQuery', 'audit');
  const queries = configuredXQueries(parseConfigForm(form).data!);
  expect(queries).toEqual([
    { query: 'work history', postType: 'both' },
    { query: 'audit', postType: 'both' },
  ]);
  form.set(
    'xSearchQuerySettings',
    JSON.stringify([queries[0], { ...queries[1], maxAgeHours: 0.5, postType: 'reply' }]),
  );
  expect(parseConfigForm(form).data).toMatchObject({
    xSearchQuery: 'work history',
    xSearchQueries: ['work history', 'audit'],
    xSearchQuerySettings: [queries[0], { query: 'audit', postType: 'reply', maxAgeHours: 0.5 }],
  });
});

test('optional X bearer token rejects whitespace and accepts unset', () => {
  expect(optionalXBearerToken.parse(undefined)).toBeUndefined();
  expect(optionalXBearerToken.parse('')).toBeUndefined();
  expect(optionalXBearerToken.parse('  token  ')).toBe('token');
  expect(() => optionalXBearerToken.parse('bad token')).toThrow();
});

/** Search with a fixture answer and return the requests X would have billed. */
async function searched(request: Partial<XRecentSearch>, answer: unknown = { meta: {} }) {
  const urls: URL[] = [];
  const result = await searchRecentXPosts(
    { query: 'audit', startTime: hoursAgo(1), maxResults: 10, ...request },
    {
      token: 'fixture',
      signal: AbortSignal.timeout(5000),
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture');
        urls.push(new URL(String(input)));
        return answer instanceof Response ? answer : Response.json(answer);
      }) as unknown as typeof fetch,
    },
  );
  return { result, urls };
}

test('a search buys one page with authors and without media', async () => {
  const { result, urls } = await searched(
    { sinceId: recentId },
    {
      data: [
        { id: '2001', text: 'older', author_id: 'u1' },
        { id: '2002', text: 'newer', author_id: 'u1' },
      ],
      includes: { users: [{ id: 'u1', username: 'pager' }] },
      meta: { next_token: 'more' },
    },
  );
  expect(result.posts.map(({ id, authorUsername }) => [id, authorUsername])).toEqual([
    ['2002', 'pager'],
    ['2001', 'pager'],
  ]);
  expect(result.hasMore).toBe(true);
  expect(urls).toHaveLength(1);
  const { searchParams: sent } = urls[0];
  expect(sent.get('expansions')).toBe('author_id,referenced_tweets.id');
  expect(sent.has('media.fields')).toBe(false);
  expect(sent.get('since_id')).toBe(recentId);
  expect(sent.has('start_time')).toBe(false);
});

test('a search never reaches past its age horizon, whatever the saved cursor', async () => {
  const { urls } = await searched({ sinceId: snowflakeAt(now.getTime() - 5 * 3_600_000) });
  expect(urls[0].searchParams.has('since_id')).toBe(false);
  expect(urls[0].searchParams.get('start_time')).toBe(hoursAgo(1));
  // A backward continuation that is already past the horizon buys nothing.
  const past = await searched({ untilId: snowflakeAt(now.getTime() - 2 * 3_600_000) });
  expect(past).toEqual({ result: { posts: [], hasMore: false }, urls: [] });
});

test('a refused or incomplete search is an error, not an empty result', async () => {
  await expect(
    searched({}, Response.json({ detail: 'Slow down' }, { status: 429 })),
  ).rejects.toThrow('X recent search failed (429): Slow down');
  await expect(searched({}, { errors: [{ message: 'Unavailable' }] })).rejects.toThrow(
    'incomplete search response',
  );
});

test('post ids compare by age', () => {
  expect(compareSnowflake('1001', '1002')).toBeLessThan(0);
  expect(compareSnowflake('999', '1002')).toBeLessThan(0);
  expect(compareSnowflake('1002', '1002')).toBe(0);
});

test('older ancestors and bounded accessible conversation are evidence even when recent search is partial', async () => {
  const tweet = (id: string, conversation_id = '100') => ({
    id,
    conversation_id,
    author_id: '10',
    text: id.repeat(600),
    created_at: '2025-01-01T00:00:00Z',
  });
  const context = await fetchXThreadContext(reply, 'app-only', (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = new URL(String(input));
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer app-only');
    expect(init?.method ?? 'GET').toBe('GET');
    if (url.pathname === '/2/tweets') {
      expect(url.searchParams.get('ids')).toBe('100,104');
      return Response.json({ data: [tweet('100'), tweet('104')] });
    }
    expect(url.searchParams.get('query')).toBe('conversation_id:100');
    expect(url.searchParams.has('start_time')).toBe(false);
    return Response.json({
      data: [tweet('104'), tweet('103'), tweet('102', '90')],
      meta: { next_token: 'more' },
    });
  }) as unknown as typeof fetch);
  expect(context.posts.map((p) => [p.id, p.role])).toEqual([
    ['100', 'Root'],
    ['104', 'Parent'],
    ['103', 'Conversation'],
  ]);
  expect(context.posts.every((p) => p.text.length === 1000)).toBe(true);
  expect(context.notes).toContain('Only part of the accessible conversation is shown.');
});

test('inaccessible ancestors and an unavailable conversation yield explicit missing evidence', async () => {
  const context = await fetchXThreadContext(
    reply,
    'fixture',
    (async () => new Response(null, { status: 403 })) as unknown as typeof fetch,
  );
  expect(context.posts).toEqual([]);
  expect(context.notes).toEqual([
    'Direct parent unavailable.',
    'Root post unavailable.',
    'Conversation search unavailable.',
  ]);
});

test('quotes retain separate original text and identify an inaccessible original', async () => {
  const { quotedOriginalContext } = await import('@/lib/runtime/x/thread-context');
  const refs = [{ type: 'quoted', id: '100' }];
  const original = {
    id: '100',
    author_id: '10',
    conversation_id: '90',
    created_at: '2025-01-01T00:00:00Z',
    text: 'Original claim',
  };
  expect(quotedOriginalContext(refs, [original])?.posts).toEqual([
    { id: '100', author: '10', role: 'Quoted original', text: 'Original claim' },
  ]);
  expect(quotedOriginalContext(refs, [{ ...original, id: '99' }])?.notes).toEqual([
    'Quoted original unavailable (post 100).',
  ]);
  expect(quotedOriginalContext([{ type: 'retweeted', id: '100' }], [original])).toBeUndefined();
});
