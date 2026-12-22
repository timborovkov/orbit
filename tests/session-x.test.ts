import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import './shim-server-only';

import { budgetDefaults } from '@/lib/budgets';
import { closeDb, db } from '@/lib/db';
import { runAsPrincipal } from '@/lib/principal';
import { claimJobs, enqueueJob } from '@/lib/queue/jobs';
import { scheduleChannelWork } from '@/lib/runtime/channels/registry';
import { configSchema } from '@/lib/runtime/config';
import { processOutboundJob } from '@/lib/runtime/outbound/process';
import { CHANNEL_OUTBOUND_JOB } from '@/lib/runtime/outbound/types';
import { encryptCredential, encryptSecret } from '@/lib/runtime/secrets';
import { runSession } from '@/lib/runtime/sessions/engine';
import { createSession, ensureMission, postEvent } from '@/lib/runtime/sessions/store';
import { DM_POLL } from '@/lib/runtime/x/dm/input';
import { processDmPoll } from '@/lib/runtime/x/dm/poll';
import { syncFollowing } from '@/lib/runtime/x/following/work';
import { processXMentions } from '@/lib/runtime/x/mentions';
import { processXOwnReplies } from '@/lib/runtime/x/own-replies';
import { xReader, XReadLimitError } from '@/lib/runtime/x/reads';
import { xReplySecretSubject } from '@/lib/runtime/x/reply';
import { xReplyKey } from '@/lib/runtime/x/reply-input';
import { X_FOLLOWING_JOB, X_MENTIONS_JOB, X_OWN_REPLIES_JOB } from '@/lib/runtime/x/types';
import { persistLifecycle } from '@/lib/server/lifecycle-mutations';
import { setManualXReplyReview } from '@/lib/server/manual-x-reply-cutover';
import { getXReplyReviews, reviewXReply } from '@/lib/server/manual-x-reply-reviews';
import { recordConsent, reviewProposedAction } from '@/lib/server/policy-mutations';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
process.env.DATABASE_URL = databaseUrl;
process.env.APP_URL = 'http://localhost:3000';
process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
process.env.X_BEARER_TOKEN = 'fixture-app-token';

const sql = postgres(databaseUrl);
const [controls] = await sql`SELECT paused FROM controls WHERE id=1`;
await sql`UPDATE controls SET paused=false WHERE id=1`;
const admin = 'admin@example.test';
const signal = new AbortController().signal;
const agentIds: string[] = [];

/** Every request the X fixture received since the test began. */
let requests: { method: string; url: URL; body: unknown }[] = [];
let answer: (url: URL, body: unknown, method: string) => unknown = () => ({ data: [], meta: {} });
const x = spyOn(globalThis, 'fetch').mockImplementation(
  Object.assign(
    (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname !== 'api.x.com') throw new Error(`Unexpected request to ${url.hostname}`);
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      const method = init?.method ?? 'GET';
      requests.push({ method, url, body });
      const reply = answer(url, body, method);
      return Promise.resolve(reply instanceof Response ? reply : Response.json(reply));
    },
    { preconnect: () => undefined },
  ),
);

beforeEach(() => {
  requests = [];
  answer = () => ({ data: [], meta: {} });
});

afterAll(async () => {
  for (const id of agentIds) {
    await persistLifecycle(admin, id, 'stopped');
    await sql`DELETE FROM jobs WHERE payload->>'agentId'=${id} AND status IN ('pending','claimed')`;
  }
  await sql`UPDATE controls SET paused=${controls.paused} WHERE id=1`;
  x.mockRestore();
  await sql.end();
  await closeDb();
});

let accounts = Number(String(Date.now()).slice(-9));
async function seed({
  tools = [],
  approve = [],
  lifecycle = 'live',
  budgets = {},
  config = {},
  scopes = [],
}: {
  tools?: string[];
  approve?: string[];
  lifecycle?: string;
  budgets?: object;
  config?: object;
  scopes?: string[];
} = {}) {
  const id = randomUUID();
  agentIds.push(id);
  const account = String(7_000_000_000 + accounts++);
  await sql`INSERT INTO agents(id,name,mission,lifecycle,budgets,enabled_tools,approval_tools)
    VALUES(${id},'X agent','Fixture',${lifecycle},
      ${sql.json({ ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null, ...budgets })},
      ${sql.json(tools)},${sql.json(approve)})`;
  const saved = {
    name: 'X agent',
    limits: { responseDelaySeconds: 0 },
    routines: {
      'x.public-replies': { enabled: true, mode: 'automatic', delaySeconds: 0 },
      'x.publication': { enabled: true, mode: 'automatic' },
    },
    ...config,
  };
  const [version] = await sql<{ id: string }[]>`
    INSERT INTO agent_configurations(agent_id,version,config,actor)
    SELECT ${id},1,config || ${sql.json(saved)},'test' FROM templates WHERE id='support'
    RETURNING id`;
  await sql`INSERT INTO agent_credentials VALUES(${id},${encryptCredential(id, 'fixture')})`;
  const [connection] = await sql<{ connection_id: string }[]>`
    INSERT INTO x_reply_credentials(agent_id,user_id,username,encrypted_token,ai_reply_approved_at,
      ai_reply_approved_by,oauth_scopes)
    VALUES(${id},${account},'orbit_fixture',
      ${encryptSecret(xReplySecretSubject(id), 'fixture-user-token')},now(),${admin},${scopes})
    RETURNING connection_id`;
  return { id, account, connectionId: connection.connection_id, versionId: version.id };
}
type Agent = Awaited<ReturnType<typeof seed>>;

const missionOf = async (agent: Agent) => {
  const id = await db().transaction((tx) => ensureMission(tx, agent.id));
  if (!id) throw new Error('The agent has no configuration.');
  return id;
};
const plain = <T extends object>(rows: Iterable<T>) => [...rows].map((row) => ({ ...row }));
const inbox = async (agent: Agent) =>
  plain(
    await sql<{ key: string; type: string; source: string; body: string }[]>`
    SELECT i.key,i.type,i.source,i.body FROM session_inbox i JOIN agent_sessions s ON s.id=i.session_id
    WHERE s.agent_id=${agent.id} AND i.type<>'message'
    ORDER BY i.created_at,i.id`,
  );
const readsToday = async (agent: Agent) => {
  const [usage] = await sql<{ x_reads: number }[]>`
    SELECT x_reads FROM usage_counters WHERE agent_id=${agent.id} AND period='day'`;
  return usage?.x_reads ?? 0;
};
const consent = (agent: Agent, author: string) =>
  recordConsent({
    actor: admin,
    agentId: agent.id,
    recipient: `x:${author}`,
    scope: 'x.reply',
    evidence: 'They asked for an answer.',
    granted: true,
  });

type Offered = { function: { name: string; description: string } }[];

/** Wake a session, let the model make one call through the real engine, and read its result. */
async function call(agent: Agent, tool: string, input: unknown, session?: string) {
  const sessionId = session ?? (await missionOf(agent));
  await db().transaction((tx) =>
    postEvent(tx, sessionId, {
      key: randomUUID(),
      source: 'administrator',
      type: 'message',
      body: 'Carry on.',
    }),
  );
  const [{ job_id: jobId }] = await sql<{ job_id: string }[]>`
    SELECT job_id FROM agent_sessions WHERE id=${sessionId}`;
  let offered: Offered = [];
  let step = 0;
  const model = Object.assign(
    async (target: string | URL | Request, init?: RequestInit) => {
      const address = target instanceof Request ? target.url : String(target);
      const quoted = /models\/(.+)\/endpoints$/.exec(address);
      if (quoted)
        return Response.json({
          data: {
            id: quoted[1],
            endpoints: [
              {
                tag: 'fixture',
                context_length: 200_000,
                supported_parameters: ['tools', 'tool_choice', 'max_tokens'],
                pricing: { prompt: '0.000003', completion: '0.000015' },
              },
            ],
          },
        });
      offered = (JSON.parse(init?.body as string) as { tools: Offered }).tools;
      const calling = step++ === 0 && offered.some((entry) => entry.function.name === tool);
      return Response.json({
        id: 'fixture',
        model: 'fixture',
        choices: [
          {
            index: 0,
            finish_reason: calling ? 'tool_calls' : 'stop',
            message: {
              role: 'assistant',
              content: calling ? '' : 'Done.',
              tool_calls: calling
                ? [
                    {
                      id: 'call_0',
                      type: 'function',
                      function: { name: tool, arguments: JSON.stringify(input) },
                    },
                  ]
                : undefined,
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.001 },
      });
    },
    { preconnect: () => undefined },
  );
  await runSession({ id: jobId, payload: { sessionId } }, signal, { fetchImpl: model });
  await sql`UPDATE jobs SET status='completed' WHERE id=${jobId}`;
  const [made] = await sql<{ output: { result: Record<string, unknown> } }[]>`
    SELECT output FROM session_tool_calls WHERE session_id=${sessionId} AND tool=${tool}
    ORDER BY seq DESC LIMIT 1`;
  return {
    result: made?.output.result,
    offered: new Map(offered.map((entry) => [entry.function.name, entry.function.description])),
  };
}

const reviews = (agent: Agent) =>
  runAsPrincipal({ actor: admin, scope: 'operate', credentialId: 'session-x' }, () =>
    getXReplyReviews(agent.id, false, 1),
  );

const testSession = (agent: Agent) =>
  db().transaction((tx) =>
    createSession(tx, {
      agentId: agent.id,
      configurationId: agent.versionId,
      kind: 'playground',
      simulated: true,
      objective: 'Fixture',
      actor: admin,
    }),
  );

const intents = async (agent: Agent) =>
  plain(await sql`SELECT * FROM action_intents WHERE agent_id=${agent.id} ORDER BY created_at`);

/** Do what the worker does with the agent's next delivery. */
async function deliver(agent: Agent) {
  await sql`UPDATE jobs SET available_at=now() - interval '1 second' WHERE type=${CHANNEL_OUTBOUND_JOB}
    AND status='pending' AND payload->>'outboundId' IN (SELECT id::text FROM outbound_actions WHERE agent_id=${agent.id})`;
  for (const job of await claimJobs({
    workerId: 'session-x',
    types: [CHANNEL_OUTBOUND_JOB],
    limit: 50,
  }))
    await processOutboundJob(job, signal);
  const [sent] =
    await sql`SELECT * FROM outbound_actions WHERE agent_id=${agent.id} ORDER BY created_at DESC LIMIT 1`;
  return sent;
}

/** A claimed job of this type, as the worker hands it to its handler. */
async function check(agent: Agent, type: string) {
  await sql`DELETE FROM jobs WHERE type=${type}`;
  await db().transaction((tx) =>
    enqueueJob(tx, {
      type,
      payload: { agentId: agent.id, connectionId: agent.connectionId },
      maxAttempts: 20,
    }),
  );
  const [job] = await claimJobs({ workerId: 'session-x', types: [type] });
  return job;
}

// X post ids carry their time.
let postIds = BigInt(Date.now() - 1_288_834_974_657) << 22n;
const newId = () => String(++postIds);
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function xPost(id: string, author: string, text: string, extra: object = {}) {
  return {
    id,
    author_id: author,
    conversation_id: id,
    text,
    created_at: minutesAgo(10),
    ...extra,
  };
}
const user = (id: string, username = `user${id.slice(-6)}`) => ({
  id,
  username,
  name: 'A person',
  protected: false,
});
const mentions = (agent: Agent) => ({ entities: { mentions: [{ id: agent.account }] } });

/** A post that mentions the account, received through the regular check. */
async function receiveMention(agent: Agent, author: string, text = 'What do you think?') {
  const id = newId();
  answer = () => ({
    data: [xPost(id, author, `@orbit_fixture ${text}`, mentions(agent))],
    includes: { users: [user(author)] },
    meta: {},
  });
  await processXMentions(await check(agent, X_MENTIONS_JOB), signal);
  return id;
}

/** A post the agent found by itself. */
async function findPost(agent: Agent, author: string, extra: object = mentions(agent)) {
  const id = newId();
  answer = () => ({
    data: [xPost(id, author, 'Which tool keeps a work history?', extra)],
    includes: { users: [user(author)] },
    meta: {},
  });
  await call(agent, 'x_search_posts', { query: `"work history" ${id}` });
  return id;
}

/** X accepts everything and reports the post that a reply is checked against. */
function acceptWrites(agent: Agent, author: string) {
  answer = (url, body) => {
    if (body) return { data: { id: newId() } };
    const id = url.pathname.split('/').at(-1) ?? '';
    return { data: { id, author_id: author, ...mentions(agent) } };
  };
}

test('a search returns new posts once, remembers them and counts what X billed', async () => {
  const agent = await seed({
    tools: ['x.engage'],
    config: { xSearchQueries: ['work history', 'standup notes'] },
  });
  const id = newId();
  answer = () => ({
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
    hasMore: false,
  });
  expect(found.offered.get('x_search_posts')).toContain('"work history", "standup notes"');
  expect(await readsToday(agent)).toBe(2);
  expect(requests[0].url.searchParams.get('since_id')).toBeNull();

  await call(agent, 'x_search_posts', { query: 'work history' });
  expect(requests[1].url.searchParams.get('since_id')).toBe(id);
  await call(agent, 'x_search_posts', { query: 'work history', includeSeen: true });
  expect(requests[2].url.searchParams.get('since_id')).toBeNull();
  // A post the agent found by itself does not come back to it as an event.
  expect(await inbox(agent)).toHaveLength(0);
});

test('suggested searches that are switched off are not suggested', async () => {
  const agent = await seed({
    tools: ['x.engage'],
    config: { xSearchQueries: ['work history'], xDiscoveryPaused: true },
  });
  const { offered } = await call(agent, 'x_search_posts', { query: 'anything' });
  expect(offered.get('x_search_posts')).not.toContain('work history');
});

test('the daily read limit stops the agent’s tools and its inbox until it renews', async () => {
  const agent = await seed({ tools: ['x.reply', 'x.engage'], budgets: { dailyXReads: 130 } });
  const author = '601';
  answer = (url) => ({
    data: Array.from({ length: Number(url.searchParams.get('max_results')) }, () =>
      xPost(newId(), author, 'A post'),
    ),
    includes: { users: [user(author)] },
    meta: {},
  });
  // The limit leaves room for a small page with everything X may bill for it, not for fifty posts.
  await call(agent, 'x_search_posts', { query: 'one', limit: 50 });
  const size = Number(requests[0].url.searchParams.get('max_results'));
  expect(size).toBeGreaterThanOrEqual(10);
  expect(size).toBeLessThan(50);
  expect(await readsToday(agent)).toBeLessThanOrEqual(130);

  await sql`UPDATE usage_counters SET x_reads=100 WHERE agent_id=${agent.id}`;
  const sent = requests.length;
  const refused = await call(agent, 'x_search_posts', { query: 'two' });
  const renewal = new Date();
  renewal.setUTCHours(24, 0, 0, 0);
  expect(refused.result).toEqual({ error: expect.stringContaining(renewal.toISOString()) });
  expect(await processXMentions(await check(agent, X_MENTIONS_JOB), signal)).toEqual({
    deferUntil: renewal,
  });
  expect(requests).toHaveLength(sent);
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
  answer = () => ({ data: [1, 2, 3, 4].map((id) => ({ id })) });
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
  expect(requests.filter(({ method }) => method === 'POST').map(({ body }) => body)).toEqual([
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
  // Mentions are only read for an agent that may answer them.
  requests = [];
  await receiveMention(joining, author);
  expect(requests).toHaveLength(0);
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
  answer = () => ({
    data: [xPost(postId, author, '@orbit_fixture hello', mentions(agent))],
    includes: { users: [user(author)] },
    meta: {},
  });
  await processXMentions(await check(agent, X_MENTIONS_JOB), signal);
  expect(await inbox(agent)).toMatchObject([{ key: `x:${postId}` }]);
});

test('replies in the agent’s own threads reach its inbox', async () => {
  const agent = await seed({ tools: ['x.reply', 'x.post'] });
  answer = () => ({ data: { id: newId() } });
  expect(
    (await call(agent, 'x_post', { text: 'We shipped the work history.' })).result,
  ).toMatchObject({ status: 'queued' });
  const root = await deliver(agent);
  expect(root).toMatchObject({ status: 'sent' });
  const commentId = newId();
  answer = () => ({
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

test('nothing is read for an agent that is paused or has no use for it', async () => {
  const paused = await seed({ tools: ['x.reply'], lifecycle: 'paused' });
  const posting = await seed({ tools: ['x.post'], scopes: ['follows.read', 'follows.write'] });
  for (const agent of [paused, posting]) {
    await processXMentions(await check(agent, X_MENTIONS_JOB), signal);
    await processXOwnReplies(await check(agent, X_OWN_REPLIES_JOB), signal);
    await syncFollowing(await check(agent, X_FOLLOWING_JOB), signal);
  }
  expect(requests).toHaveLength(0);
});

test('a session in a test reads X but changes nothing', async () => {
  const agent = await seed({ tools: ['x.reply', 'x.engage', 'x.post', 'social.feed'] });
  const sessionId = await testSession(agent);
  const postId = newId();
  answer = () => ({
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
  answer = () => page;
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
  answer = (_, body) =>
    body ? { data: { dm_event_id: newId(), dm_conversation_id: conversation } } : page;
  expect(await deliver(agent)).toMatchObject({ status: 'sent' });
  expect(requests.at(-1)?.body).toEqual({ text: 'Of course.\n\nReply STOP to opt out.' });
  expect((await call(agent, 'x_dm_reply', { messageId, text: 'Twice?' })).result).not.toMatchObject(
    { status: 'queued' },
  );
});

test('the agent follows with a reason, within the limit, and only unfollows its own', async () => {
  const agent = await seed({
    tools: ['x.follow', 'x.unfollow'],
    scopes: ['follows.read', 'follows.write', 'users.read', 'tweet.read'],
    config: { routines: { 'x.following': { following: { target: 1, cap: 2 } } } },
  });
  answer = () => ({ data: [{ id: '4001', username: 'colleague' }], meta: { result_count: 1 } });
  const next = await syncFollowing(await check(agent, X_FOLLOWING_JOB), signal);
  expect(next?.deferUntil.getTime()).toBeGreaterThan(Date.now() + 6 * 86_400_000);
  expect(requests).toHaveLength(1);

  expect(
    (await call(agent, 'x_unfollow', { username: 'colleague', reason: 'Quiet' })).result,
  ).toHaveProperty('error');
  answer = () => ({ data: { id: '4002', username: 'source' } });
  expect(
    (await call(agent, 'x_follow', { username: '@Source', reason: 'Posts primary data' })).result,
  ).toMatchObject({ status: 'queued' });
  expect(
    (await call(agent, 'x_follow', { username: 'another', reason: 'Fixture' })).result,
  ).toEqual({ error: expect.stringContaining('limit of 2') });

  let follows = false;
  answer = (url, body, method) => {
    if (method === 'DELETE') return { data: { following: false } };
    if (body) return { data: { following: false, pending_follow: true } };
    if (url.pathname.endsWith(`/${agent.account}`))
      return { data: { id: agent.account, public_metrics: { following_count: 1 } } };
    return {
      data: { id: '4002', username: 'source', connection_status: follows ? ['following'] : [] },
    };
  };
  expect(await deliver(agent)).toMatchObject({ status: 'sent' });
  expect(requests.filter(({ method }) => method === 'POST')).toHaveLength(1);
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
  expect(requests.filter(({ method }) => method === 'DELETE')).toHaveLength(1);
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
    [X_FOLLOWING_JOB, X_MENTIONS_JOB, X_OWN_REPLIES_JOB].sort(),
  );
  expect(config.xSearchQueries).toEqual(['work history']);
  expect(config).not.toHaveProperty('xDiscoveryFilters');
});
