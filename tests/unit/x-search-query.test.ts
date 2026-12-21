import { expect, test } from 'bun:test';

import { parseConfigForm } from '@/lib/config-form';
import { defaultDiscoveryFilters } from '@/lib/runtime/x/discovery-filters';
import { createLiveXSearchAdapter } from '@/lib/runtime/x/live';
import { configuredXQueries, xQueryRequest } from '@/lib/runtime/x/search-query';
import { fetchXThreadContext } from '@/lib/runtime/x/thread-context';

const now = new Date('2026-11-28T12:00:00Z');
const snowflakeAt = (time: number) => String(BigInt(time - 1288834974657) << BigInt(22));
const recentId = snowflakeAt(now.getTime() - 30 * 60_000);
const reply = {
  id: '105',
  text: 'Matched reply',
  createdAt: now.toISOString(),
  conversationId: '100',
  raw: { referenced_tweets: [{ id: '104', type: 'replied_to' }] },
};

test('legacy agent and template queries inherit age and both post types; editing round-trips filter rules', () => {
  const form = new FormData();
  for (const [key, value] of Object.entries({
    name: 'Agent',
    role: '',
    personality: '',
    mission: '',
    instructions: '',
    engagementCriteria: '',
    mainModel: 'fixture',
    evaluatorModel: 'fixture',
  }))
    form.set(key, value);
  form.append('xSearchQuery', 'work history');
  form.append('xSearchQuery', 'audit');
  const filters = { ...defaultDiscoveryFilters(), maxPostAgeHours: 4 };
  form.set('xDiscoveryFilters', JSON.stringify(filters));
  const config = parseConfigForm(form).data!;
  const queries = configuredXQueries(config);
  expect(queries).toEqual([
    { query: 'work history', postType: 'both' },
    { query: 'audit', postType: 'both' },
  ]);
  expect(xQueryRequest(queries[0], filters, now).startTime).toBe('2026-11-28T08:00:00.000Z');
  form.set(
    'xSearchQuerySettings',
    JSON.stringify([queries[0], { ...queries[1], maxAgeHours: 0.5, postType: 'reply' }]),
  );
  expect(parseConfigForm(form).data).toMatchObject({
    xSearchQuery: 'work history',
    xSearchQueries: ['work history', 'audit'],
    xDiscoveryFilters: filters,
    xSearchQuerySettings: [queries[0], { query: 'audit', postType: 'reply', maxAgeHours: 0.5 }],
  });
});

test('X pushes query type and either age or cursor on every page', async () => {
  const urls: URL[] = [];
  const adapter = createLiveXSearchAdapter('fixture', (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture');
    const url = new URL(String(input));
    urls.push(url);
    return Response.json({
      meta: url.searchParams.has('pagination_token') ? {} : { next_token: 'more' },
    });
  }) as unknown as typeof fetch);
  const q = { query: 'audit OR history', postType: 'reply' as const, maxAgeHours: 1 };
  await adapter.searchRecent(xQueryRequest(q, defaultDiscoveryFilters(), now));
  await adapter.searchRecent(
    xQueryRequest({ ...q, postType: 'original' }, defaultDiscoveryFilters(), now, recentId),
  );
  expect(urls.length).toBe(4);
  for (const { searchParams: p } of urls.slice(0, 2)) {
    expect(p.get('start_time')).toBe('2026-11-28T11:00:00.000Z');
    expect(p.has('since_id')).toBe(false);
    expect(p.get('query')).toBe('(audit OR history) is:reply');
  }
  for (const { searchParams: p } of urls.slice(2)) {
    expect(p.get('query')).toContain('(audit OR history) -is:reply');
    expect(p.get('since_id')).toBe(recentId);
    expect(p.has('start_time')).toBe(false);
  }
});

test('X never pages back past the age horizon, whatever the saved cursor', async () => {
  const urls: URL[] = [];
  const adapter = createLiveXSearchAdapter('fixture', (async (input: RequestInfo | URL) => {
    urls.push(new URL(String(input)));
    return Response.json({ meta: {} });
  }) as unknown as typeof fetch);
  const q = { query: 'audit', postType: 'both' as const, maxAgeHours: 1 };
  const oldId = snowflakeAt(now.getTime() - 5 * 3_600_000);
  await adapter.searchRecent(xQueryRequest(q, defaultDiscoveryFilters(), now, oldId));
  expect(urls).toHaveLength(1);
  expect(urls[0]!.searchParams.has('since_id')).toBe(false);
  expect(urls[0]!.searchParams.get('start_time')).toBe('2026-11-28T11:00:00.000Z');

  // A backward continuation that is already past the horizon buys nothing.
  const result = await adapter.searchRecent({
    ...xQueryRequest(q, defaultDiscoveryFilters(), now, oldId),
    untilId: snowflakeAt(now.getTime() - 2 * 3_600_000),
  });
  expect(result.posts).toEqual([]);
  expect(urls).toHaveLength(1);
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

test('X discovery buys author and media expansions only when asked', async () => {
  const urls: URL[] = [];
  const adapter = createLiveXSearchAdapter('fixture', (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    urls.push(url);
    if (url.pathname === '/2/users')
      return Response.json({ data: [{ id: '7', username: 'ada', name: 'Ada' }] });
    return Response.json({ meta: {} });
  }) as unknown as typeof fetch);
  const q = { query: 'audit', postType: 'both' as const };
  await adapter.searchRecent({
    ...xQueryRequest(q, defaultDiscoveryFilters(), now),
    includeAuthors: false,
    includeMedia: false,
  });
  await adapter.searchRecent(xQueryRequest(q, defaultDiscoveryFilters(), now));
  expect(urls[0]!.searchParams.get('expansions')).toBe('referenced_tweets.id');
  expect(urls[0]!.searchParams.has('user.fields')).toBe(false);
  expect(urls[0]!.searchParams.has('media.fields')).toBe(false);
  expect(urls[1]!.searchParams.get('expansions')).toBe(
    'author_id,referenced_tweets.id,attachments.media_keys',
  );

  const users = await adapter.lookupUsers!(['7']);
  expect(urls[2]!.searchParams.get('ids')).toBe('7');
  expect(users.get('7')).toMatchObject({ username: 'ada' });
});
