import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';

import './shim-server-only';

import { db } from '@/lib/db';
import { runAsPrincipal } from '@/lib/principal';
import { expireStaleApprovals } from '@/lib/runtime/approval-work';
import { scheduleChannelWork } from '@/lib/runtime/channels/registry';
import { configSchema } from '@/lib/runtime/config';
import { xTools } from '@/lib/runtime/sessions/tools/x';
import { X_OUT_OF_CREDITS } from '@/lib/runtime/x/credits';
import { DM_POLL } from '@/lib/runtime/x/dm/input';
import { processDmPoll } from '@/lib/runtime/x/dm/poll';
import { syncFollowing } from '@/lib/runtime/x/following/work';
import { processXMentions } from '@/lib/runtime/x/mentions';
import { processXOwnReplies, processXQuotes } from '@/lib/runtime/x/own-replies';
import { xReader, XReadLimitError } from '@/lib/runtime/x/reads';
import { xReplyKey } from '@/lib/runtime/x/reply-input';
import {
  X_FOLLOWING_JOB,
  X_MENTIONS_JOB,
  X_OWN_REPLIES_JOB,
  X_QUOTES_JOB,
} from '@/lib/runtime/x/types';
import { agents, agentSessions } from '@/lib/schema';
import { listConversations } from '@/lib/server/conversation-queries';
import { setManualXReplyReview } from '@/lib/server/manual-x-reply-cutover';
import {
  countRepliesToPost,
  getXReplyConversation,
  reviewXReply,
} from '@/lib/server/manual-x-reply-reviews';
import { reviewProposedAction } from '@/lib/server/policy-mutations';

import {
  acceptWrites,
  admin,
  type Agent,
  call,
  check,
  consent,
  deliver,
  findPost,
  finish,
  inbox,
  intents,
  mentions,
  minutesAgo,
  newId,
  readsToday,
  receiveMention,
  resetXApi,
  seed,
  signal,
  sql,
  start,
  testSession,
  user,
  xApi,
  xPost,
} from './x-session-harness';

beforeAll(start);
beforeEach(resetXApi);
afterAll(finish);

/** The posts whose reply waits in Conversations, with the replies themselves. */
const reviews = (agent: Agent) =>
  runAsPrincipal({ actor: admin, scope: 'operate', credentialId: 'session-x' }, async () => {
    const { items } = await listConversations(agent.id);
    const waiting = items.filter(({ kind, state }) => kind === 'x' && state === 'waiting');
    const groups = (
      await Promise.all(waiting.map(({ id }) => getXReplyConversation(agent.id, id)))
    ).flatMap((group) => group ?? []);
    return {
      groups,
      pending: groups.flatMap(({ drafts }) => drafts).filter(({ outcome }) => !outcome).length,
    };
  });

const toPost = (agent: Agent) =>
  runAsPrincipal({ actor: admin, scope: 'operate', credentialId: 'session-x' }, async () =>
    (await countRepliesToPost()).get(agent.id),
  );

test('an empty X balance is told to the agent, and the next paid answer ends it', async () => {
  const agent = await seed({
    tools: ['x.follow'],
    scopes: ['follows.read', 'follows.write', 'users.read', 'tweet.read'],
  });
  const since = async () => {
    const [row] = await sql`SELECT out_of_credits_at AS at FROM x_reply_credentials
      WHERE agent_id=${agent.id}`;
    return row!.at as Date | null;
  };
  xApi.answer = () => ({ data: [], meta: { result_count: 0 } });
  await syncFollowing(await check(agent, X_FOLLOWING_JOB), signal);
  const follow = { username: 'source', reason: 'Posts primary data' };
  xApi.answer = () => new Response('{}', { status: 402 });
  expect((await call(agent, 'x_follow', follow)).result).toEqual({ error: X_OUT_OF_CREDITS });
  const first = await since();
  expect(first).toBeInstanceOf(Date);

  // An unrelated failure says nothing about the balance.
  xApi.answer = () => new Response('{}', { status: 503 });
  expect((await call(agent, 'x_follow', follow)).result).toEqual({
    error: expect.stringContaining('did not answer'),
  });
  expect(await since()).toEqual(first);

  xApi.answer = () => ({ data: { id: '4102', username: 'source' } });
  await call(agent, 'x_follow', follow);
  expect(await since()).toBeNull();
});

test('a search returns new posts once, remembers them and counts what X billed', async () => {
  const agent = await seed({
    tools: ['x.engage'],
    config: { xSearchQueries: ['work history', 'standup notes'] },
  });
  const id = newId();
  xApi.answer = () => ({
    data: [xPost(id, '501', 'Which tool keeps a work history?')],
    includes: { users: [user('501', 'ada')] },
    meta: {},
  });
  const found = await call(agent, 'x_search_posts', { query: 'work history' });
  expect(found.result).toMatchObject({
    untrustedPosts: [
      {
        postId: id,
        author: { id: '501', username: 'ada' },
        text: 'Which tool keeps a work history?',
        cannotReply: expect.stringContaining('X requires'),
      },
    ],
  });
  expect(found.offered.get('x_search_posts')).toContain('"work history", "standup notes"');
  expect(await readsToday(agent)).toBe(2);
  expect(xApi.requests[0].url.searchParams.get('since_id')).toBeNull();

  await call(agent, 'x_search_posts', { query: 'work history' });
  expect(xApi.requests[1].url.searchParams.get('since_id')).toBe(id);
  await call(agent, 'x_search_posts', { query: 'work history', includeSeen: true });
  expect(xApi.requests[2].url.searchParams.get('since_id')).toBeNull();
  // A post the agent found by itself does not come back to it as an event.
  expect(await inbox(agent)).toHaveLength(0);
});

test('only a post that quotes the agent’s own account can be answered, in a search or its feed', async () => {
  const agent = await seed({ tools: ['x.reply', 'x.engage', 'social.feed'] });
  const [own, other, quotesOwn, quotesOther] = [newId(), newId(), newId(), newId()];
  const quoting = (id: string) => ({ referenced_tweets: [{ type: 'quoted', id }] });
  xApi.answer = () => ({
    data: [
      xPost(quotesOther, '512', 'Look at this', quoting(other)),
      xPost(quotesOwn, '512', 'Look at that', quoting(own)),
    ],
    includes: {
      users: [user('512', 'ada')],
      tweets: [xPost(own, agent.account, 'My post'), xPost(other, '513', 'Their post')],
    },
    meta: { result_count: 2 },
  });
  for (const [tool, input] of [
    ['x_search_posts', { query: 'look' }],
    ['x_home_feed', {}],
  ] as const) {
    const posts = (await call(agent, tool, input)).result!.untrustedPosts as object[];
    expect(posts[0]).toMatchObject({
      postId: quotesOther,
      cannotReply: expect.stringContaining('X requires'),
    });
    expect(posts[1]).toMatchObject({ postId: quotesOwn });
    expect(posts[1]).not.toHaveProperty('cannotReply');
  }
});

test('the home feed is a separate permission and is read as the agent’s own account', async () => {
  const without = await call(await seed({ tools: ['x.reply'] }), 'x_home_feed', {});
  expect(without.offered.has('x_home_feed')).toBe(false);
  expect(xApi.requests).toHaveLength(0);

  const agent = await seed({ tools: ['x.reply', 'social.feed'] });
  const [addressed, other] = [newId(), newId()];
  xApi.answer = () => ({
    data: [
      xPost(addressed, '511', '@orbit_fixture hello', mentions(agent)),
      xPost(other, '511', 'Good morning'),
    ],
    includes: { users: [user('511', 'ada')] },
    meta: { result_count: 2, next_token: 'older' },
  });
  const { result } = await call(agent, 'x_home_feed', {});
  expect(result).toMatchObject({
    untrustedPosts: [
      { postId: addressed, author: { username: 'ada' } },
      { postId: other, cannotReply: expect.stringContaining('X requires') },
    ],
    nextCursor: 'older',
  });
  expect((result!.untrustedPosts as object[])[0]).not.toHaveProperty('cannotReply');
  expect(xApi.requests).toHaveLength(1);
  expect(xApi.requests[0]).toMatchObject({ token: 'fixture-user-token' });
  expect(xApi.requests[0].url.pathname).toBe(
    `/2/users/${agent.account}/timelines/reverse_chronological`,
  );
  expect(await readsToday(agent)).toBeGreaterThan(0);
});

test('the agent learns why its home feed cannot be read, and a test keeps no trends', async () => {
  const agent = await seed({ tools: ['x.post', 'social.feed'] });
  xApi.answer = () => new Response('{}', { status: 429 });
  expect((await call(agent, 'x_home_feed', {})).result).toEqual({
    error: expect.stringContaining('Try again later'),
  });
  xApi.answer = () => ({ data: [{ trend_name: 'Work logs' }] });
  const saved = () =>
    sql`SELECT 1 FROM x_reply_credentials WHERE agent_id=${agent.id} AND trend_snapshot::text LIKE '%Work logs%'`;
  const inTest = await call(agent, 'x_trends', {}, await testSession(agent));
  expect(JSON.stringify(inTest.result)).toContain('Work logs');
  expect(await saved()).toHaveLength(0);
  await call(agent, 'x_trends', {});
  expect(await saved()).toHaveLength(1);
});

test('a post is read with its thread, a profile with its posts, and trends with a clear refusal', async () => {
  const agent = await seed({ tools: ['x.reply', 'x.post'] });
  const [root, answer] = [newId(), newId()];
  const reply = xPost(answer, '521', 'I disagree', {
    conversation_id: root,
    referenced_tweets: [{ type: 'replied_to', id: root }],
  });
  xApi.answer = (url) => {
    if (url.pathname.endsWith('/search/recent')) return { data: [], meta: {} };
    if (url.pathname.includes('/by/username/')) return { data: user('521', 'ada') };
    if (url.pathname.endsWith('/tweets') && url.pathname.includes('/users/521/'))
      return { data: [xPost(answer, '521', 'I disagree')], meta: {} };
    if (url.pathname === '/2/tweets')
      return url.searchParams.get('ids') === answer
        ? { data: [reply], includes: { users: [user('521', 'ada')] } }
        : { data: [xPost(root, '522', 'Work logs are useless', { created_at: minutesAgo(20) })] };
    return new Response('{}', { status: 403 });
  };
  expect((await call(agent, 'x_read_post', { postId: answer })).result).toMatchObject({
    untrustedPost: { postId: answer, author: { username: 'ada' }, text: 'I disagree' },
    untrustedThread: { posts: [{ id: root, role: 'Root and parent' }] },
  });
  expect((await call(agent, 'x_read_profile', { username: 'ada' })).result).toMatchObject({
    untrustedProfile: { username: 'ada' },
    untrustedPosts: [{ postId: answer, author: { username: 'ada' } }],
  });
  expect((await call(agent, 'x_trends', {})).result).toEqual({
    untrustedTrends: { error: 'This X account has no access to trends.' },
  });
  // A name that would change the address of the request never reaches X.
  const before = xApi.requests.length;
  await call(agent, 'x_read_profile', { username: '../me' });
  expect(xApi.requests).toHaveLength(before);
});

test('switching discovery off takes the search away and leaves the other reads', async () => {
  const agent = await seed({
    tools: ['x.engage'],
    config: { xSearchQueries: ['work history'], xDiscoveryPaused: true },
  });
  const { offered } = await call(agent, 'x_search_posts', { query: 'anything' });
  expect(offered.has('x_search_posts')).toBe(false);
  expect(offered.has('x_read_post')).toBe(true);
  expect(xApi.requests).toHaveLength(0);
});

test('the rest of a search is reached with its cursor, whatever earlier searches found', async () => {
  const agent = await seed({ tools: ['x.engage'] });
  const [known, oldest, older, newest] = [newId(), newId(), newId(), newId()];
  const found = (ids: string[], more: boolean) => {
    xApi.answer = () => ({
      data: ids.map((id) => xPost(id, '501', `Post ${id}`)),
      includes: { users: [user('501', 'ada')] },
      meta: more ? { next_token: 'more' } : {},
    });
  };
  const search = async (cursor?: string) =>
    (await call(agent, 'x_search_posts', { query: 'work history', cursor })).result as {
      untrustedPosts: { postId: string }[];
      nextCursor?: string;
    };
  const bounds = () => {
    const params = xApi.requests.at(-1)!.url.searchParams;
    return [params.get('since_id'), params.get('until_id')];
  };
  found([known], false);
  expect((await search()).nextCursor).toBeUndefined();
  found([newest, older], true);
  const first = await search();
  expect(bounds()).toEqual([known, null]);
  found([oldest], false);
  const second = await search(first.nextCursor);
  expect(bounds()).toEqual([known, older]);
  expect(second.untrustedPosts).toMatchObject([{ postId: oldest }]);
  expect(second.nextCursor).toBeUndefined();
});

test('the images of a post are described by a call of their own, only while that is on', async () => {
  const image = 'https://pbs.twimg.com/media/fixture.jpg';
  const looking = await seed({
    tools: ['x.engage'],
    config: { routines: { 'x.public-replies': { enabled: true, inspectPublicMedia: true } } },
  });
  const id = newId();
  xApi.answer = (url) =>
    url.hostname === 'openrouter.ai'
      ? {
          id: 'fixture',
          model: 'fixture',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: 'A chart that falls.' },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.002 },
        }
      : {
          data: [xPost(id, '501', 'Look at this', { attachments: { media_keys: ['3_1'] } })],
          includes: {
            users: [user('501', 'ada')],
            media: [{ media_key: '3_1', type: 'photo', url: image }],
          },
          meta: {},
        };
  const read = await call(looking, 'x_look_at_images', { postId: id });
  expect(read.result).toEqual({ images: 1, untrustedDescription: 'A chart that falls.' });
  const asked = xApi.requests.find(({ url }) => url.hostname === 'openrouter.ai')!;
  expect(JSON.stringify(asked.body)).toContain(image);
  // Both the session's own two calls and this one count.
  const [{ spend_micros: spent }] =
    await sql`SELECT spend_micros FROM agent_sessions WHERE agent_id=${looking.id} AND kind='mission'`;
  expect(Number(spent)).toBe(4000);
  // Now that the post is stored with its images, X is not asked for it again.
  const before = xApi.requests.length;
  await call(looking, 'x_look_at_images', { postId: id });
  expect(xApi.requests.slice(before).map(({ url }) => url.hostname)).toEqual(['openrouter.ai']);

  xApi.answer = (url) =>
    url.hostname === 'openrouter.ai' ? new Response('{}', { status: 404 }) : { data: [] };
  expect((await call(looking, 'x_look_at_images', { postId: id })).result).toMatchObject({
    error: expect.stringContaining('may not support images'),
  });
  const not = await seed({ tools: ['x.engage'] });
  expect(
    (await call(not, 'x_look_at_images', { postId: id })).offered.has('x_look_at_images'),
  ).toBe(false);
});

test('an approval that expires frees its target, a rejection does not', async () => {
  const agent = await seed({ tools: ['x.reply'], approve: ['x.reply'] });
  const author = newId();
  await consent(agent, author);
  const postId = await receiveMention(agent, author);
  const reply = async () =>
    (await call(agent, 'x_reply', { postId, text: 'Hello.', reason: 'Fixture' })).result;
  await reply();
  await sql`UPDATE action_intents SET review_expires_at=now() - interval '1 minute' WHERE agent_id=${agent.id}`;
  await expireStaleApprovals();
  expect(await intents(agent)).toMatchObject([
    { review_status: 'rejected', review_note: 'expired' },
  ]);
  expect((await inbox(agent)).at(-1)!.body).toContain('You may propose it again');
  await reply();
  const [, again] = await intents(agent);
  expect(again).toMatchObject({
    review_status: 'pending',
    idempotency_key: xReplyKey(agent.id, agent.account, postId),
  });
  await runAsPrincipal({ actor: admin, scope: 'operate', credentialId: 'session-x' }, () =>
    reviewProposedAction(admin, agent.id, again.id as string, 'rejected'),
  );
  await reply();
  expect(await intents(agent)).toHaveLength(2);
});

test('the daily read limit stops the agent’s tools and its inbox until it renews', async () => {
  const agent = await seed({ tools: ['x.reply', 'x.engage'], budgets: { dailyXReads: 130 } });
  const author = '601';
  xApi.answer = (url) => ({
    data: Array.from({ length: Number(url.searchParams.get('max_results')) }, () =>
      xPost(newId(), author, 'A post'),
    ),
    includes: { users: [user(author)] },
    meta: {},
  });
  // The limit leaves room for a small page with everything X may bill for it, not for fifty posts.
  await call(agent, 'x_search_posts', { query: 'one', limit: 50 });
  const size = Number(xApi.requests[0].url.searchParams.get('max_results'));
  expect(size).toBeGreaterThanOrEqual(10);
  expect(size).toBeLessThan(50);
  expect(await readsToday(agent)).toBeLessThanOrEqual(130);

  await sql`UPDATE usage_counters SET x_reads=100 WHERE agent_id=${agent.id}`;
  const sent = xApi.requests.length;
  const refused = await call(agent, 'x_search_posts', { query: 'two' });
  const renewal = new Date();
  renewal.setUTCHours(24, 0, 0, 0);
  expect(refused.result).toEqual({ error: expect.stringContaining(renewal.toISOString()) });
  expect(await processXMentions(await check(agent, X_MENTIONS_JOB), signal)).toEqual({
    deferUntil: renewal,
  });
  expect(xApi.requests).toHaveLength(sent);
  expect(await readsToday(agent)).toBeLessThanOrEqual(130);
  const [status] =
    await sql`SELECT mentions_poll_result FROM x_reply_credentials WHERE agent_id=${agent.id}`;
  expect(status.mentions_poll_result).toContain('read limit');
});

test('parallel reads cannot pass the limit together', async () => {
  const agent = await seed({ budgets: { dailyXReads: 10 } });
  const lookup = () =>
    xReader(agent.id)('https://api.x.com/2/tweets?ids=1,2,3,4').then(
      () => 'read',
      (error: unknown) => error instanceof XReadLimitError,
    );
  xApi.answer = () => ({ data: [1, 2, 3, 4].map((id) => ({ id })) });
  const outcomes = await Promise.all([lookup(), lookup(), lookup(), lookup()]);
  expect(outcomes.filter((outcome) => outcome === 'read')).toHaveLength(2);
  expect(outcomes.filter((outcome) => outcome === true)).toHaveLength(2);
  expect(await readsToday(agent)).toBe(8);
});

test('a mention reaches the inbox once and the answer goes out once', async () => {
  const agent = await seed({ tools: ['x.reply'] });
  const author = newId();
  await consent(agent, author);
  const postId = await receiveMention(agent, author);
  const [event, ...rest] = await inbox(agent);
  expect(rest).toHaveLength(0);
  expect(event).toMatchObject({ key: `x:${postId}`, type: 'x mention', source: 'external' });
  expect(JSON.parse(event.body)).toMatchObject({ postId, author: { id: author } });

  const reply = { postId, text: 'Happy to help.', reason: 'They asked us.' };
  expect((await call(agent, 'x_reply', reply)).result).toMatchObject({ status: 'queued' });
  const [intent] = await intents(agent);
  expect(intent).toMatchObject({
    idempotency_key: xReplyKey(agent.id, agent.account, postId),
    recipients: [`x:${author}`],
    decision: 'allow',
  });
  acceptWrites(agent, author);
  expect(await deliver(agent)).toMatchObject({ status: 'sent' });
  expect(xApi.requests.filter(({ method }) => method === 'POST').map(({ body }) => body)).toEqual([
    { text: 'Happy to help.', reply: { in_reply_to_tweet_id: postId }, made_with_ai: true },
  ]);

  const again = await call(agent, 'x_reply', { ...reply, text: 'One more thing.' });
  expect(again.result).toMatchObject({ status: 'already recorded', delivery: 'sent' });
  expect(await intents(agent)).toHaveLength(1);
});

test('an agent that replied before the change does not reply again', async () => {
  const agent = await seed({ tools: ['x.reply'] });
  const author = newId();
  await consent(agent, author);
  const postId = await receiveMention(agent, author);
  await sql`INSERT INTO action_intents(agent_id,action_type,recipients,payload,idempotency_key,decision,reasons)
    VALUES(${agent.id},'x.reply',${sql.json([`x:${author}`])},${sql.json({ draft: 'Earlier', xUserId: agent.account })},
      ${xReplyKey(agent.id, agent.account, postId)},'allow','[]')`;
  await call(agent, 'x_reply', { postId, text: 'Again', reason: 'Fixture' });
  expect((await intents(agent)).map(({ payload }) => payload.draft)).toEqual(['Earlier']);
});

const stopReading = (agentId: string) =>
  sql`UPDATE agent_configurations SET config=jsonb_set(config,'{routines,x.public-replies,enabled}','false')
    WHERE agent_id=${agentId}`;

test('answers and uninvited replies are allowed separately, whatever the agent claims', async () => {
  const author = newId();
  const answering = await seed({ tools: ['x.reply'] });
  const joining = await seed({ tools: ['x.engage'] });
  for (const agent of [answering, joining]) await consent(agent, author);
  const text = { text: 'Hello.', reason: 'They mentioned you, so this is an answer.' };

  const found = await findPost(answering, author);
  expect((await call(answering, 'x_reply', { postId: found, ...text })).result).toMatchObject({
    error: 'Refused by policy.',
  });
  const mentioned = await receiveMention(answering, author);
  expect((await call(answering, 'x_reply', { postId: mentioned, ...text })).result).toMatchObject({
    status: 'queued',
  });

  const other = await findPost(joining, author);
  expect((await call(joining, 'x_reply', { postId: other, ...text })).result).toMatchObject({
    status: 'queued',
  });
  // Reading what arrives has its own switch.
  await stopReading(joining.id);
  xApi.requests = [];
  await receiveMention(joining, author);
  expect(xApi.requests).toHaveLength(0);
});

test('approval and dispatch check the permission of an uninvited reply again', async () => {
  const author = newId();
  const agent = await seed({ tools: ['x.reply', 'x.engage'], approve: ['x.engage'] });
  await consent(agent, author);
  const reply = { text: 'Hello.', reason: 'Fixture' };
  const mentioned = await receiveMention(agent, author);
  expect((await call(agent, 'x_reply', { postId: mentioned, ...reply })).result).toMatchObject({
    status: 'queued',
  });
  const postId = await findPost(agent, author);
  expect((await call(agent, 'x_reply', { postId, ...reply })).result).toMatchObject({
    status: 'waiting for approval',
  });
  const pending = (await intents(agent)).find(({ payload }) => payload.postId === postId)!;
  expect(pending.review_status).toBe('pending');

  await sql`UPDATE agents SET enabled_tools='["x.reply"]' WHERE id=${agent.id}`;
  expect(await reviewProposedAction(admin, agent.id, pending.id, 'approved')).toHaveProperty(
    'error',
  );
  await sql`UPDATE agents SET enabled_tools='["x.reply","x.engage"]' WHERE id=${agent.id}`;
  await sql`UPDATE action_intents SET review_status='pending' WHERE id=${pending.id}`;
  expect(await reviewProposedAction(admin, agent.id, pending.id, 'approved')).not.toHaveProperty(
    'error',
  );
  await sql`UPDATE agents SET enabled_tools='["x.reply"]' WHERE id=${agent.id}`;
  acceptWrites(agent, author);
  await deliver(agent);
  const statuses = await sql<{ post: string; status: string }[]>`
    SELECT i.payload->>'postId' AS post,o.status FROM outbound_actions o
    JOIN action_intents i ON i.id=o.intent_id WHERE o.agent_id=${agent.id}`;
  expect(Object.fromEntries(statuses.map(({ post, status }) => [post, status]))).toEqual({
    [mentioned]: 'sent',
    [postId]: 'blocked',
  });
});

test('a post found by search that later addresses the account counts as an arrival', async () => {
  const author = newId();
  const agent = await seed({ tools: ['x.reply', 'x.engage'] });
  const postId = await findPost(agent, author);
  xApi.answer = () => ({
    data: [xPost(postId, author, '@orbit_fixture hello', mentions(agent))],
    includes: { users: [user(author)] },
    meta: {},
  });
  await processXMentions(await check(agent, X_MENTIONS_JOB), signal);
  expect(await inbox(agent)).toMatchObject([{ key: `x:${postId}` }]);
});

test('replies in the agent’s own threads reach its inbox', async () => {
  const agent = await seed({ tools: ['x.reply', 'x.post'] });
  xApi.answer = () => ({ data: { id: newId() } });
  expect(
    (await call(agent, 'x_post', { text: 'We shipped the work history.' })).result,
  ).toMatchObject({ status: 'queued' });
  const root = await deliver(agent);
  expect(root).toMatchObject({ status: 'sent' });
  const commentId = newId();
  xApi.answer = () => ({
    data: [
      xPost(commentId, '777', 'Does it export?', {
        conversation_id: root.provider_message_id,
        referenced_tweets: [{ type: 'replied_to', id: root.provider_message_id }],
      }),
    ],
    includes: { users: [user('777', 'grace')] },
    meta: {},
  });
  await processXOwnReplies(await check(agent, X_OWN_REPLIES_JOB), signal);
  const event = (await inbox(agent)).find(({ key }) => key === `x:${commentId}`)!;
  expect(event).toMatchObject({ type: 'x reply under your post', source: 'external' });
  expect(JSON.parse(event.body)).toMatchObject({
    answers: { text: 'We shipped the work history.' },
    cannotReply: expect.stringContaining('X requires'),
  });

  await sql`INSERT INTO publication_metrics(outbound_id,hours_after_post,observed_at,impressions,likes,reposts,replies)
    VALUES(${root.id},1,now(),200,8,1,1)`;
  expect((await call(agent, 'x_my_posts', {})).result).toMatchObject({
    posts: [
      {
        postId: root.provider_message_id,
        text: 'We shipped the work history.',
        performance: [{ hoursAfterPost: 1, impressions: 200, likes: 8 }],
      },
    ],
  });
});

test('quotes of the agent’s own posts reach its inbox only while it watches for them', async () => {
  const settings = (monitorEngagement: boolean) => ({
    routines: { 'x.public-replies': { enabled: true, monitorEngagement } },
  });
  const agent = await seed({ tools: ['x.reply', 'x.post'], config: settings(true) });
  xApi.answer = () => ({ data: { id: newId() } });
  await call(agent, 'x_post', { text: 'We shipped the work history.' });
  const own = await deliver(agent);
  const postId = own.provider_message_id as string;
  const [other, quoteId] = [newId(), newId()];
  xApi.requests = [];
  xApi.answer = () => ({
    data: [
      xPost(quoteId, '777', 'This is what I needed', {
        referenced_tweets: [{ type: 'quoted', id: postId }],
      }),
      xPost(other, '778', 'About something else', {
        referenced_tweets: [{ type: 'quoted', id: newId() }],
      }),
    ],
    includes: { users: [user('777', 'grace'), user('778', 'joan')] },
    meta: {},
  });
  await processXQuotes(await check(agent, X_QUOTES_JOB), signal);
  expect(xApi.requests).toHaveLength(1);
  expect(xApi.requests[0].url.searchParams.get('query')).toContain(`quotes_of_tweet_id:${postId}`);
  const quotes = async () =>
    (await inbox(agent)).filter(({ type }) => type === 'x quote of your post');
  const [event] = await quotes();
  expect(event).toMatchObject({ key: `x:${quoteId}`, source: 'external' });
  expect(event.body).toContain('We shipped the work history.');
  expect(JSON.parse(event.body)).not.toHaveProperty('cannotReply');
  await processXQuotes(await check(agent, X_QUOTES_JOB), signal);
  expect(xApi.requests[1].url.searchParams.get('since_id')).toBe(quoteId);
  expect(await quotes()).toHaveLength(1);

  await sql`UPDATE agent_configurations SET config=config || ${sql.json(settings(false))} WHERE agent_id=${agent.id}`;
  await processXQuotes(await check(agent, X_QUOTES_JOB), signal);
  expect(xApi.requests).toHaveLength(2);
});

test('nothing is read for an agent that is paused or has no use for it', async () => {
  const paused = await seed({ tools: ['x.reply'], lifecycle: 'paused' });
  const posting = await seed({ tools: ['x.post'], scopes: ['follows.read', 'follows.write'] });
  await stopReading(posting.id);
  for (const agent of [paused, posting]) {
    await processXMentions(await check(agent, X_MENTIONS_JOB), signal);
    await processXOwnReplies(await check(agent, X_OWN_REPLIES_JOB), signal);
    await syncFollowing(await check(agent, X_FOLLOWING_JOB), signal);
  }
  expect(xApi.requests).toHaveLength(0);
});

test('a session in a test reads X but changes nothing', async () => {
  const agent = await seed({ tools: ['x.reply', 'x.engage', 'x.post', 'social.feed'] });
  const sessionId = await testSession(agent);
  const postId = newId();
  xApi.answer = () => ({
    data: [xPost(postId, '888', 'A post')],
    includes: { users: [user('888')] },
    meta: {},
  });
  const search = await call(agent, 'x_search_posts', { query: 'anything' }, sessionId);
  expect(search.result).toHaveProperty('untrustedPosts');
  expect(search.offered.has('x_home_feed')).toBe(false);
  expect(await sql`SELECT id FROM source_events WHERE agent_id=${agent.id}`).toHaveLength(0);
  expect(
    (await call(agent, 'x_reply', { postId, text: 'Hi', reason: 'Fixture' }, sessionId)).result,
  ).not.toHaveProperty('status', 'queued');
  expect((await call(agent, 'x_post', { text: 'A post' }, sessionId)).result).toMatchObject({
    status: 'suppressed',
  });
  expect(await sql`SELECT id FROM outbound_actions WHERE agent_id=${agent.id}`).toHaveLength(0);
  expect(await sql`SELECT id FROM x_reply_reviews WHERE agent_id=${agent.id}`).toHaveLength(0);
});

test('an evaluation is offered nothing that calls X outside its recorded results', async () => {
  const agent = await seed({
    tools: ['x.reply', 'x.post', 'x.follow', 'social.feed', 'x_dm.reply'],
    scopes: ['follows.write'],
  });
  await sql`UPDATE x_reply_credentials SET dm_enabled_at=now() WHERE agent_id=${agent.id}`;
  const sessionId = await testSession(agent);
  await sql`UPDATE agent_sessions SET kind='evaluation' WHERE id=${sessionId}`;
  const session = (await db().select().from(agentSessions)).find(({ id }) => id === sessionId)!;
  const row = (await db().select().from(agents)).find(({ id }) => id === agent.id)!;
  const [{ config }] =
    await sql`SELECT config FROM agent_configurations WHERE id=${agent.versionId}`;
  const offered = async (kind: 'evaluation' | 'playground') => {
    const tools = await xTools({
      session: { ...session, kind },
      agent: row,
      config: configSchema.parse(config),
      signal,
    });
    if (!('map' in tools)) throw new Error('Expected a list of tools.');
    return tools.map(({ name }) => name);
  };
  const tried = await offered('playground');
  expect(tried).toContain('x_follow');
  expect(tried).toContain('x_read_dms');
  const evaluated = await offered('evaluation');
  expect(evaluated).toContain('x_reply');
  expect(evaluated).not.toContain('x_follow');
  expect(evaluated).not.toContain('x_home_feed');
  // Its live threads hold the answer the agent really gave.
  expect(evaluated).not.toContain('x_read_dms');
  expect(xApi.requests).toHaveLength(0);
});

test('a reply posted by hand waits for the administrator and its outcome comes back', async () => {
  const agent = await seed();
  await setManualXReplyReview(admin, agent.id, true);
  const author = newId();
  // An administrator may post where X refuses an automated reply.
  const postId = await findPost(agent, author, {});
  const reply = { postId, text: 'We built one for this.', reason: 'They ask for our product.' };
  const { result } = await call(agent, 'x_reply', reply);
  expect(result).toMatchObject({ status: 'suppressed' });
  expect(JSON.stringify(result)).toContain('manual X reply review');
  expect((await call(agent, 'x_reply', { ...reply, text: 'Again' })).result).toMatchObject({
    error: expect.stringContaining('waits for review'),
  });
  expect(await sql`SELECT id FROM outbound_actions WHERE agent_id=${agent.id}`).toHaveLength(0);

  const { groups, pending } = await reviews(agent);
  expect(pending).toBe(1);
  expect(await toPost(agent)).toBe(1);
  const [draft] = groups[0].drafts;
  expect(draft).toMatchObject({ postId, original: reply.text, rationale: reply.reason });
  const common = { agentId: agent.id, reviewId: draft.id, revision: draft.revision };
  expect(
    await reviewXReply(admin, {
      ...common,
      operation: 'posted',
      text: 'We made one for this.',
      url: null,
      acknowledged: 0,
    }),
  ).toHaveProperty('message');
  expect(await toPost(agent)).toBeUndefined();
  const outcome = (await inbox(agent)).find(({ type }) => type === 'x reply review')!;
  expect(JSON.parse(outcome.body)).toMatchObject({
    postId,
    yourDraft: reply.text,
    postedText: 'We made one for this.',
  });
  expect((await call(agent, 'x_reply', reply)).result).toMatchObject({
    error: expect.stringContaining('already posted'),
  });
});

test('turning on manual review takes over replies that still wait', async () => {
  const author = newId();
  const agent = await seed({ tools: ['x.reply'], approve: ['x.reply'] });
  await consent(agent, author);
  const postId = await receiveMention(agent, author);
  await call(agent, 'x_reply', { postId, text: 'Hello.', reason: 'They asked.' });
  await setManualXReplyReview(admin, agent.id, true);
  const { groups } = await reviews(agent);
  expect(groups).toMatchObject([
    { postId, drafts: [{ original: 'Hello.', rationale: 'They asked.', runId: null }] },
  ]);
  expect(await intents(agent)).toMatchObject([
    { moved_to_manual_review: true, review_status: null },
  ]);
});

/** Switch direct messages on, with one that has just arrived. */
async function withDms(agent: Agent, peer: string) {
  await sql`UPDATE x_reply_credentials SET oauth_scopes=${dmScopes},dm_enabled_at=now()-interval '1 day',
    dm_reply_mode='automatic',dm_replies_since=now()-interval '1 day',dm_automatic_since=now()-interval '1 day'
    WHERE agent_id=${agent.id}`;
  const conversation = [peer, agent.account]
    .sort((a, b) => Number(BigInt(a) - BigInt(b)))
    .join('-');
  const page = {
    data: [
      {
        id: newId(),
        event_type: 'MessageCreate',
        dm_conversation_id: conversation,
        sender_id: peer,
        created_at: minutesAgo(5),
        text: 'Can you help me?',
      },
    ],
    meta: {},
  };
  return { page, conversation };
}

const dmScopes = ['dm.read', 'dm.write', 'users.read', 'tweet.read', 'offline.access'];

test('a direct message reaches the inbox and its answer keeps to the reply mode', async () => {
  const agent = await seed({
    tools: ['x_dm.reply'],
    scopes: dmScopes,
    config: { routines: { 'x_dm.inbox': { enabled: true, mode: 'automatic' } } },
  });
  await sql`UPDATE x_reply_credentials SET dm_enabled_at=now()-interval '1 day',dm_reply_mode='automatic',
    dm_replies_since=now()-interval '1 day',dm_automatic_since=now()-interval '1 day' WHERE agent_id=${agent.id}`;
  const peer = newId();
  const [first, second] =
    BigInt(peer) < BigInt(agent.account) ? [peer, agent.account] : [agent.account, peer];
  const conversation = `${first}-${second}`;
  const eventId = newId();
  const page = {
    data: [
      {
        id: eventId,
        event_type: 'MessageCreate',
        dm_conversation_id: conversation,
        sender_id: peer,
        created_at: minutesAgo(5),
        text: 'Can you help me?',
      },
    ],
    includes: { users: [{ id: peer, username: 'visitor' }] },
    meta: {},
  };
  xApi.answer = () => page;
  await processDmPoll(await check(agent, DM_POLL), signal);
  await processDmPoll(await check(agent, DM_POLL), signal);
  const events = await inbox(agent);
  expect(events).toMatchObject([{ type: 'x direct message', source: 'external' }]);
  const { messageId, threadId } = JSON.parse(events[0].body) as Record<string, string>;
  expect((await call(agent, 'x_read_dms', { threadId })).result).toMatchObject({
    untrustedMessages: [{ messageId, text: 'Can you help me?', canAnswer: true }],
  });
  expect((await call(agent, 'x_dm_reply', { messageId, text: 'Of course.' })).result).toMatchObject(
    { status: 'queued' },
  );
  xApi.answer = (_, body) =>
    body ? { data: { dm_event_id: newId(), dm_conversation_id: conversation } } : page;
  expect(await deliver(agent)).toMatchObject({ status: 'sent' });
  expect(xApi.requests.at(-1)?.body).toEqual({ text: 'Of course.\n\nReply STOP to opt out.' });
  expect((await call(agent, 'x_dm_reply', { messageId, text: 'Twice?' })).result).not.toMatchObject(
    { status: 'queued' },
  );
  const state = () =>
    runAsPrincipal(
      { actor: admin, scope: 'operate', credentialId: 'session-x' },
      async () =>
        (await listConversations(agent.id)).items.find(({ kind }) => kind === 'dm')?.state,
    );
  expect(await state()).toBe('answered');
  // They write again. The answer to their first message does not answer this one.
  xApi.answer = () => ({
    ...page,
    data: [
      { ...page.data[0], id: newId(), created_at: new Date().toISOString(), text: 'And one more.' },
    ],
  });
  await processDmPoll(await check(agent, DM_POLL), signal);
  expect(await state()).toBe('open');
});

test('the agent follows with a reason, within the limit, and only unfollows its own', async () => {
  const agent = await seed({
    tools: ['x.follow', 'x.unfollow'],
    scopes: ['follows.read', 'follows.write', 'users.read', 'tweet.read'],
    config: { routines: { 'x.following': { following: { target: 1, cap: 2 } } } },
  });
  xApi.answer = () => ({
    data: [{ id: '4001', username: 'colleague' }],
    meta: { result_count: 1 },
  });
  const next = await syncFollowing(await check(agent, X_FOLLOWING_JOB), signal);
  expect(next?.deferUntil.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
  expect(xApi.requests).toHaveLength(1);

  expect(
    (await call(agent, 'x_unfollow', { username: 'colleague', reason: 'Quiet' })).result,
  ).toHaveProperty('error');
  xApi.answer = () => ({ data: { id: '4002', username: 'source' } });
  expect(
    (await call(agent, 'x_follow', { username: '@Source', reason: 'Posts primary data' })).result,
  ).toMatchObject({ status: 'queued' });
  expect(
    (await call(agent, 'x_follow', { username: 'another', reason: 'Fixture' })).result,
  ).toEqual({ error: expect.stringContaining('limit of 2') });

  let follows = false;
  xApi.answer = (url, body, method) => {
    if (method === 'DELETE') return { data: { following: false } };
    if (body) return { data: { following: false, pending_follow: true } };
    if (url.pathname.endsWith(`/${agent.account}`))
      return { data: { id: agent.account, public_metrics: { following_count: 1 } } };
    return {
      data: { id: '4002', username: 'source', connection_status: follows ? ['following'] : [] },
    };
  };
  expect(await deliver(agent)).toMatchObject({ status: 'sent' });
  expect(xApi.requests.filter(({ method }) => method === 'POST')).toHaveLength(1);
  follows = true;
  expect((await call(agent, 'x_list_following', {})).result).toMatchObject({
    total: 2,
    target: 1,
    limit: 2,
    accounts: [
      { username: 'source', followedByYou: true, reason: 'Posts primary data' },
      { username: 'colleague', followedByYou: false },
    ],
  });
  // Unfollowing always waits for an administrator.
  expect(
    (await call(agent, 'x_unfollow', { username: 'source', reason: 'Off topic now' })).result,
  ).toMatchObject({ status: 'waiting for approval' });
  const [unfollow] = (await intents(agent)).slice(-1);
  expect(await reviewProposedAction(admin, agent.id, unfollow.id, 'approved')).toHaveProperty(
    'message',
  );
  // Protecting the account after the approval keeps it.
  await sql`UPDATE x_following SET pin_handle=username WHERE agent_id=${agent.id} AND managed`;
  expect(await deliver(agent)).toMatchObject({ status: 'blocked' });
  await sql`UPDATE x_following SET pin_handle=null WHERE agent_id=${agent.id} AND managed`;
  await call(agent, 'x_unfollow', { username: 'source', reason: 'Off topic now' });
  const [again] = (await intents(agent)).slice(-1);
  await reviewProposedAction(admin, agent.id, again.id, 'approved');
  expect(await deliver(agent)).toMatchObject({ status: 'sent' });
  expect(xApi.requests.filter(({ method }) => method === 'DELETE')).toHaveLength(1);
  expect(
    await sql`SELECT target_id FROM x_following WHERE agent_id=${agent.id} AND managed`,
  ).toHaveLength(0);
});

test('only the checks a connection needs are scheduled, and settings of the past still parse', async () => {
  const agent = await seed({
    tools: ['x.reply'],
    scopes: ['follows.read', 'follows.write'],
    config: {
      xSearchQuery: 'work history',
      xDiscoveryMaxPostsPerPoll: 20,
      xDiscoveryFilters: { version: 1, maxPostAgeHours: 2, rules: [] },
    },
  });
  const [stored] =
    await sql`SELECT config FROM agent_configurations WHERE agent_id=${agent.id} AND version=1`;
  const config = configSchema.parse(stored.config);
  for (let round = 0; round < 2; round++)
    await db().transaction((tx) => scheduleChannelWork(tx, agent.id, config));
  const jobs = await sql<{ type: string }[]>`
    SELECT type FROM jobs WHERE payload->>'agentId'=${agent.id} AND status='pending' AND type LIKE 'x%'
    ORDER BY type`;
  expect(jobs.map(({ type }) => type)).toEqual(
    [X_FOLLOWING_JOB, X_MENTIONS_JOB, X_OWN_REPLIES_JOB, X_QUOTES_JOB].sort(),
  );
  expect(config.xSearchQueries).toEqual(['work history']);
  expect(config).not.toHaveProperty('xDiscoveryFilters');
});

/** What disconnecting and connecting an X account leaves behind. */
async function connectAgain(agent: Agent, account = agent.account) {
  const [old] = await sql`DELETE FROM x_reply_credentials WHERE agent_id=${agent.id} RETURNING *`;
  const [{ connection_id }] = await sql<{ connection_id: string }[]>`
    INSERT INTO x_reply_credentials(agent_id,user_id,username,encrypted_token,ai_reply_approved_at,ai_reply_approved_by)
    VALUES(${agent.id},${account},'orbit_fixture',${old.encrypted_token},now(),${admin}) RETURNING connection_id`;
  return { ...agent, account, connectionId: connection_id };
}

test('a post read again after X was connected again can be answered from the new account', async () => {
  const author = newId();
  const before = await seed({ tools: ['x.reply', 'x.engage'] });
  await consent(before, author);
  const found = await findPost(before, author);
  const mentioned = await receiveMention(before, author);
  const reply = { text: 'Hello.', reason: 'Fixture' };
  const readAgain = async (agent: Agent, postId: string) => {
    expect((await call(agent, 'x_reply', { postId, ...reply })).result).toEqual({
      error: expect.stringContaining('x_read_post'),
    });
    xApi.answer = (url) =>
      url.pathname === '/2/tweets'
        ? {
            data: [xPost(postId, author, 'A post', mentions(agent))],
            includes: { users: [user(author)] },
          }
        : { data: [], meta: {} };
    await call(agent, 'x_read_post', { postId });
    return (await call(agent, 'x_reply', { postId, ...reply })).result;
  };
  const again = await connectAgain(before);
  expect(await readAgain(again, found)).toMatchObject({ status: 'queued' });
  expect(await readAgain(again, mentioned)).toMatchObject({ status: 'queued' });

  // For another account, a mention of the first one is a conversation it was not asked into.
  const third = await receiveMention(again, author);
  const other = await connectAgain(again, `${again.account}1`);
  await sql`UPDATE agents SET enabled_tools='["x.reply"]' WHERE id=${other.id}`;
  expect(await readAgain(other, third)).toMatchObject({ error: 'Refused by policy.' });
  await sql`UPDATE agents SET enabled_tools='["x.engage"]' WHERE id=${other.id}`;
  expect((await call(other, 'x_reply', { postId: third, ...reply })).result).toMatchObject({
    status: 'queued',
  });
});

test('a repeated search does not pay again for posts the agent knew from elsewhere', async () => {
  const agent = await seed({ tools: ['x.engage'] });
  const id = newId();
  xApi.answer = () => ({
    data: [xPost(id, '501', 'Which tool keeps a work history?')],
    includes: { users: [user('501', 'ada')] },
    meta: {},
  });
  for (const query of ['work history', 'history tool', 'history tool'])
    await call(agent, 'x_search_posts', { query });
  expect(xApi.requests.map(({ url }) => url.searchParams.get('since_id'))).toEqual([
    null,
    null,
    id,
  ]);
});

test('people who may not be contacted never wake the agent on X', async () => {
  const agent = await seed({ tools: ['x.reply'] });
  const author = newId();
  await sql`INSERT INTO do_not_contact(recipient,source,evidence,actor,agent_id)
    VALUES(${`x:${author}`},'opt-out','Fixture',${admin},${agent.id})`;
  try {
    const postId = await receiveMention(agent, author);
    expect(await inbox(agent)).toHaveLength(0);
    const recorded = () =>
      sql`SELECT admission_status AS status FROM source_events WHERE agent_id=${agent.id} AND provider_event_id=${postId}`;
    expect([...(await recorded())]).toEqual([{ status: 'rejected' }]);
    // Later checks leave it alone, while other people still get through.
    await receiveMention(agent, newId());
    expect(await inbox(agent)).toHaveLength(1);

    const { page } = await withDms(agent, author);
    xApi.answer = () => page;
    await processDmPoll(await check(agent, DM_POLL), signal);
    expect(await inbox(agent)).toHaveLength(1);
    expect([...(await sql`SELECT status FROM x_dm_messages WHERE agent_id=${agent.id}`)]).toEqual([
      { status: 'History' },
    ]);
  } finally {
    await sql`DELETE FROM do_not_contact WHERE recipient=${`x:${author}`}`;
  }
});

test('an answer to a direct message that the agent took back can be replaced', async () => {
  const agent = await seed({ tools: ['x_dm.reply'], approve: ['x_dm.reply'], scopes: dmScopes });
  const { page } = await withDms(agent, newId());
  xApi.answer = () => page;
  await processDmPoll(await check(agent, DM_POLL), signal);
  const { messageId } = JSON.parse((await inbox(agent))[0].body) as { messageId: string };
  // The message also names its author wherever a person can be given.
  expect((await call(agent, 'search_conversations', { person: messageId })).result).toMatchObject({
    untrustedResults: [{ channel: 'x_dm', excerpt: 'Can you help me?' }],
  });
  expect((await call(agent, 'x_dm_reply', { messageId, text: 'Teh first.' })).result).toMatchObject(
    { status: 'waiting for approval' },
  );
  const { id: actionId } = (await intents(agent)).find(
    (intent) => intent.action_type === 'x_dm.reply',
  )!;
  expect((await call(agent, 'withdraw_action', { actionId })).result).toEqual({ withdrawn: true });
  expect(
    (await call(agent, 'x_dm_reply', { messageId, text: 'The second.' })).result,
  ).toMatchObject({ status: 'waiting for approval' });
  const [{ draft }] = await sql`SELECT draft FROM x_dm_messages WHERE agent_id=${agent.id}`;
  expect(draft).toStartWith('The second.');
});

test('a draft an administrator may still post by hand keeps the agent from replying itself', async () => {
  const agent = await seed({ tools: ['x.reply'] });
  const author = newId();
  await consent(agent, author);
  await setManualXReplyReview(admin, agent.id, true);
  const postId = await receiveMention(agent, author);
  const reply = { postId, text: 'Hello.', reason: 'They asked.' };
  await call(agent, 'x_reply', reply);
  await setManualXReplyReview(admin, agent.id, false);
  expect((await reviews(agent)).pending).toBe(1);
  expect((await call(agent, 'x_reply', reply)).result).toMatchObject({
    error: expect.stringContaining('waits for review'),
  });
});

test('two Orbit agents do not reply to or follow each other', async () => {
  const [agent, other] = [
    await seed({
      tools: ['x.reply', 'x.follow'],
      scopes: ['follows.read', 'follows.write', 'users.read', 'tweet.read'],
    }),
    await seed(),
  ];
  await consent(agent, other.account);
  const postId = await receiveMention(agent, other.account);
  const refusal = { error: expect.stringContaining('Another Orbit agent') };
  expect(
    (await call(agent, 'x_reply', { postId, text: 'Hello.', reason: 'They asked.' })).result,
  ).toEqual(refusal);

  await sql`INSERT INTO x_following_sync(agent_id,account_id,synced_at)
    VALUES(${agent.id},${agent.account},now())`;
  xApi.answer = () => ({ data: { id: other.account, username: 'twin' } });
  expect((await call(agent, 'x_follow', { username: 'twin', reason: 'Fixture' })).result).toEqual(
    refusal,
  );

  // An account that becomes an agent's after the proposal is refused at delivery.
  const author = newId();
  await consent(agent, author);
  const later = await receiveMention(agent, author);
  await call(agent, 'x_reply', { postId: later, text: 'Hello.', reason: 'They asked.' });
  await sql`UPDATE x_reply_credentials SET user_id=${author} WHERE agent_id=${other.id}`;
  acceptWrites(agent, author);
  expect(await deliver(agent)).toMatchObject({ status: 'blocked' });
});
