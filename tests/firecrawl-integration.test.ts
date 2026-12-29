import { afterAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { budgetDefaults } from '@/lib/budgets';
import { closeDb } from '@/lib/db';
import { loadPolicyContext } from '@/lib/policy/gateway';
import { claimJobs, completeJob, recoverExpiredLeases, releaseClaim } from '@/lib/queue/jobs';
import { WEB_CRAWL, WEB_CRAWL_JOB, WEB_READ, WEB_SEARCH, type WebTool } from '@/lib/research';
import { processOutboundJob } from '@/lib/runtime/outbound/process';
import { CHANNEL_OUTBOUND_JOB } from '@/lib/runtime/outbound/types';
import { loadFirecrawlConfig } from '@/lib/runtime/research/connection';
import { processWebCrawl, reconcileDeadWebCrawls } from '@/lib/runtime/research/crawls';
import { loadSession } from '@/lib/runtime/sessions/store';
import { researchTools } from '@/lib/runtime/sessions/tools/research';
import { tregTools } from '@/lib/runtime/sessions/tools/treg';
import type { AuthorizedRun, SessionTool, ToolContext } from '@/lib/runtime/sessions/types';
import {
  processTregResult,
  reconcileTregResults,
  TREG_RESULT_JOB,
} from '@/lib/runtime/treg/results';
import {
  cancelWebCrawl,
  persistResearchCredential,
  persistTregGrants,
  persistWebResearchAccess,
} from '@/lib/server/research-mutations';
import { grantTregOperation } from '@/lib/server/treg-catalog';

import { act, type Call, inbox, mission } from './session-harness';

const ids: string[] = [];
const actor = 'firecrawl-integration@example.test';
const testOrigin = 'http://127.0.0.1:3002';
const environment = {
  DATABASE_URL: process.env.DATABASE_URL,
  FIRECRAWL_API_ORIGIN: process.env.FIRECRAWL_API_ORIGIN,
  FIRECRAWL_API_KEY: process.env.FIRECRAWL_API_KEY,
  TREG_API_KEY: process.env.TREG_API_KEY,
  ORBIT_ENCRYPTION_KEY: process.env.ORBIT_ENCRYPTION_KEY,
  OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
};
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@127.0.0.1:5432/orbit_test';
process.env.FIRECRAWL_API_ORIGIN = testOrigin;
process.env.FIRECRAWL_API_KEY = '';
process.env.TREG_API_KEY = '';
process.env.ORBIT_ENCRYPTION_KEY = 'b'.repeat(64);
process.env.OPENROUTER_API_KEY = 'fixture-key';

const sql = postgres(process.env.DATABASE_URL);

afterAll(async () => {
  for (const id of ids) {
    await sql`delete from policy_decisions where agent_id = ${id}`;
    await sql`delete from action_intents where agent_id = ${id}`;
    await sql`delete from jobs where payload->>'agentId' = ${id}`;
    await sql`delete from usage_counters where agent_id = ${id}`;
    await sql`delete from agent_configurations where agent_id = ${id}`;
    await sql`delete from agents where id = ${id}`;
  }
  await sql`delete from audit where actor = ${actor}`;
  for (const [key, value] of Object.entries(environment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await sql.end();
  await closeDb();
});

async function setup(grants: WebTool[]) {
  const agentId = randomUUID();
  const configId = randomUUID();
  ids.push(agentId);
  await sql`insert into agents (id, name, mission, budgets, enabled_tools, web_crawl_scopes)
    values (${agentId}, 'Web research integration', 'Research public docs.',
      ${sql.json({ ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null })},
      ${sql.json(grants)}, ${sql.json(['https://1.1.1.1/docs'])})`;
  await sql`insert into agent_configurations (id, agent_id, config, version, actor)
    select ${configId}, ${agentId}, config || '{"name":"Research"}', 1, ${actor} from templates where id = 'support'`;
  return { agentId, sessionId: await mission(agentId) };
}

type Scope = Awaited<ReturnType<typeof setup>>;

async function withProvider<T>(provider: typeof fetch, work: () => Promise<T>) {
  const previous = globalThis.fetch;
  globalThis.fetch = provider;
  try {
    return await work();
  } finally {
    globalThis.fetch = previous;
  }
}

/** The agent makes these calls in one step, against this provider. */
async function use({ sessionId }: Scope, provider: typeof fetch, ...calls: Call[]) {
  return await withProvider(provider, () => act(sql, sessionId, calls));
}

function mockProvider(records: string[], mode: 'complete' | 'lose' | 'cancel') {
  let cancelRequested = false;
  const document = {
    markdown: 'Documentation for a public topic.',
    metadata: { url: 'https://1.1.1.1/docs/guide', title: 'Public documentation' },
  };
  function respond(url: URL, init: RequestInit) {
    expect(url.origin).toBe(testOrigin);
    expect(new Headers(init.headers).has('authorization')).toBe(false);
    const method = init.method;
    records.push(method + ' ' + url.pathname + url.search);
    if (url.pathname === '/v2/search')
      return Response.json({
        data: {
          web: [
            {
              url: document.metadata.url,
              title: document.metadata.title,
              description: 'Ranked result.',
            },
          ],
        },
      });
    if (url.pathname === '/v2/scrape') return Response.json({ data: document });
    if (method === 'POST') return Response.json({ id: 'local-job' });
    if (method === 'DELETE') {
      cancelRequested = true;
      return Response.json({ status: 'cancelled' });
    }
    if (mode === 'lose') return Response.json({ code: 'JOB_NOT_FOUND' }, { status: 404 });
    if (cancelRequested)
      return Response.json({ status: 'cancelled', completed: 1, total: 1, data: [document] });
    const unrelated = { ...document, metadata: { url: 'https://1.1.1.1/docsite' } };
    return Response.json({
      status: mode === 'complete' ? 'completed' : 'scraping',
      completed: 2,
      total: 2,
      data: url.search ? [unrelated] : [document],
      next: !url.search && mode === 'complete' ? '/v2/crawl/local-job?skip=1' : null,
    });
  }
  return ((url: URL, init: RequestInit) => Promise.resolve(respond(url, init))) as typeof fetch;
}

const signal = new AbortController().signal;
async function work(worker: string, fetchRequest: typeof fetch) {
  const [job] = await claimJobs({ workerId: worker, types: [WEB_CRAWL_JOB], limit: 1 });
  expect(job).toBeDefined();
  const result = await processWebCrawl(job, worker, signal, fetchRequest);
  if (result) await releaseClaim(job.id, worker, undefined, result.deferUntil);
  else await completeJob(job.id, worker);
}

async function crawlFor({ sessionId }: Scope) {
  const [crawl] =
    await sql`select id, provider_job_id as "providerJobId", status, reason from web_crawls where session_id = ${sessionId}`;
  return crawl;
}

test('offers only granted research tools and stores ranked search and keyless read evidence', async () => {
  const scope = await setup([WEB_SEARCH, WEB_READ]);
  const requests: string[] = [];
  const provider = mockProvider(requests, 'complete');
  const { results, tools } = await use(
    scope,
    provider,
    ['web_search', { query: 'public documentation' }],
    ['web_read', { url: 'https://1.1.1.1/docs' }],
    ['web_read', { url: 'http://127.0.0.1/private' }],
    ['web_crawl', { url: 'https://1.1.1.1/docs' }],
  );
  expect(tools).toEqual(expect.arrayContaining(['web_search', 'web_read', 'web_source']));
  expect(tools).not.toContain('web_crawl');
  expect(results).toMatchObject([
    { untrustedResults: [{ url: 'https://1.1.1.1/docs/guide', excerpt: 'Ranked result.' }] },
    {
      untrustedResults: [
        { url: 'https://1.1.1.1/docs/guide', content: 'Documentation for a public topic.' },
      ],
    },
    { error: 'Enter a public HTTP(S) page URL.' },
    { error: expect.any(String) },
  ]);
  expect(requests).toEqual(['POST /v2/search', 'POST /v2/scrape']);
  const evidence = await sql`select tool from web_citations where session_id = ${scope.sessionId}`;
  expect(evidence.map((row) => row.tool).sort()).toEqual([WEB_READ, WEB_SEARCH]);

  // The grant is checked when the call is made, not only when the tool is offered.
  const revoked = await withProvider(provider, () =>
    act(sql, scope.sessionId, async () => {
      await sql`update agents set enabled_tools = '[]' where id = ${scope.agentId}`;
      return [['web_search', { query: 'public documentation' }]];
    }),
  );
  expect(revoked.results[0]).toMatchObject({ error: 'Refused by policy.' });
  expect(requests).toHaveLength(2);
});

test('prefers an encrypted agent key and falls back to the environment after removal', async () => {
  const scope = await setup([]);
  process.env.FIRECRAWL_API_KEY = 'test-env-default';
  try {
    expect(await loadFirecrawlConfig(scope.agentId)).toEqual({
      origin: testOrigin,
      key: 'test-env-default',
    });
    expect(
      await sql`select encrypted_key as "encryptedKey" from agent_firecrawl_credentials where agent_id = ${scope.agentId}`,
    ).toHaveLength(0);
    expect(
      await persistResearchCredential('Firecrawl', actor, scope.agentId, 'test-agent-override'),
    ).toMatchObject({ message: 'Agent key saved.' });
    const [stored] =
      await sql`select encrypted_key as "encryptedKey" from agent_firecrawl_credentials where agent_id = ${scope.agentId}`;
    expect(stored.encryptedKey).toMatch(/^v2:/);
    expect(stored.encryptedKey).not.toContain('test-agent-override');
    expect((await loadFirecrawlConfig(scope.agentId)).key).toBe('test-agent-override');
    await persistResearchCredential('Firecrawl', actor, scope.agentId, null);
    expect((await loadFirecrawlConfig(scope.agentId)).key).toBe('test-env-default');
  } finally {
    process.env.FIRECRAWL_API_KEY = '';
  }
});

test('resumes after worker lease loss and saves only in-scope citations', async () => {
  const scope = await setup([WEB_CRAWL]);
  const requests: string[] = [];
  const provider = mockProvider(requests, 'complete');
  const params = { url: 'https://1.1.1.1/docs', pageLimit: 2, depthLimit: 1 };
  const { results } = await use(
    scope,
    provider,
    ['web_crawl', { url: 'https://1.1.1.1/docsite' }],
    ['web_crawl', params],
    ['web_crawl', params],
  );
  expect(results).toMatchObject([
    { reasons: ['The crawl URL is outside this agent’s approved scope.'] },
    { status: 'queued', crawlId: expect.any(String) },
    { error: 'This agent already has an active crawl.' },
  ]);
  const [initial] = await claimJobs({ workerId: 'worker-before-crash', types: [WEB_CRAWL_JOB] });
  await processWebCrawl(initial, 'worker-before-crash', signal, provider);
  expect(await crawlFor(scope)).toMatchObject({
    providerJobId: 'local-job',
    status: 'running',
  });
  await sql`update jobs set claim_expires_at = now() - interval '1 second' where id = ${initial.id}`;
  await recoverExpiredLeases();
  await work('worker-after-restart', provider);
  await work('worker-after-restart', provider);
  expect(requests).toEqual([
    'POST /v2/crawl',
    'GET /v2/crawl/local-job',
    'GET /v2/crawl/local-job?skip=1',
  ]);
  expect(await crawlFor(scope)).toMatchObject({ status: 'completed' });
  const evidence = await sql`select url from web_citations where session_id = ${scope.sessionId}`;
  expect(evidence.map(({ url }) => url)).toEqual(['https://1.1.1.1/docs/guide']);

  // The outcome wakes the agent, as outside data, with the IDs its tools take.
  const [event] = await inbox(sql, scope.sessionId, 'web.crawl');
  expect(event).toMatchObject({
    source: 'external',
    body: expect.stringContaining(`Crawl ${results[1].crawlId as string}`),
  });
  const [{ id: sourceId }] =
    await sql`select id from web_citations where session_id = ${scope.sessionId}`;
  expect(event.body).toContain(sourceId);
  const source = await use(
    scope,
    provider,
    ['web_source', { sourceId }],
    ['web_source', { sourceId: randomUUID() }],
  );
  expect(source.results).toMatchObject([
    { untrustedResult: { content: 'Documentation for a public topic.' } },
    { error: 'There is no saved page with this ID.' },
  ]);
});

test('records a lost provider job and confirms provider cancellation after grant revocation', async () => {
  const lost = await setup([WEB_CRAWL]);
  const provider = mockProvider([], 'lose');
  await use(lost, provider, ['web_crawl', { url: 'https://1.1.1.1/docs' }]);
  await work('lost-worker', provider);
  await work('lost-worker', provider);
  expect(await crawlFor(lost)).toMatchObject({
    status: 'failed',
    reason: expect.stringContaining('missing or expired'),
  });

  const scope = await setup([WEB_CRAWL]);
  const requests: string[] = [];
  const cancelProvider = mockProvider(requests, 'cancel');
  await use(scope, cancelProvider, ['web_crawl', { url: 'https://1.1.1.1/docs' }]);
  await work('cancel-worker', cancelProvider);
  await persistWebResearchAccess(actor, scope.agentId, { tools: { [WEB_CRAWL]: false } });
  await work('cancel-worker', cancelProvider);
  await work('cancel-worker', cancelProvider);
  expect(requests).toEqual([
    'POST /v2/crawl',
    'DELETE /v2/crawl/local-job',
    'GET /v2/crawl/local-job',
  ]);
  const cancelled = await crawlFor(scope);
  expect(cancelled.status).toBe('cancelled');
  for (const [{ sessionId }, outcome] of [
    [lost, 'failed'],
    [scope, 'cancelled'],
  ] as const) {
    const events = await inbox(sql, sessionId, 'web.crawl');
    expect(events).toHaveLength(1);
    expect(events[0].body).toContain(`: ${outcome}.`);
  }
  expect(await cancelWebCrawl(actor, lost.agentId, cancelled.id)).toEqual({
    error: 'Crawl not found.',
  });
});

test('a crawl nobody can finish still reaches the agent', async () => {
  const provider = mockProvider([], 'complete');
  const cancelled = await setup([WEB_CRAWL]);
  await use(cancelled, provider, ['web_crawl', { url: 'https://1.1.1.1/docs' }]);
  const queued = await crawlFor(cancelled);
  expect(await cancelWebCrawl(actor, cancelled.agentId, queued.id)).toHaveProperty('message');
  expect((await inbox(sql, cancelled.sessionId, 'web.crawl'))[0].body).toContain(': cancelled.');
  await work('cancelled-worker', provider);

  const dead = await setup([WEB_CRAWL]);
  await use(dead, provider, ['web_crawl', { url: 'https://1.1.1.1/docs' }]);
  await sql`update jobs set status = 'dead' where payload->>'agentId' = ${dead.agentId}
    and type = ${WEB_CRAWL_JOB}`;
  await reconcileDeadWebCrawls();
  await reconcileDeadWebCrawls();
  expect(await crawlFor(dead)).toMatchObject({ status: 'failed' });
  const events = await inbox(sql, dead.sessionId, 'web.crawl');
  expect(events).toHaveLength(1);
  expect(events[0].body).toContain('exhausted its retries');
});

test('reserves daily page capacity before dispatch and leaves excess crawls unqueued', async () => {
  const scope = await setup([WEB_CRAWL]);
  const provider = mockProvider([], 'complete');
  const crawl: Call = ['web_crawl', { url: 'https://1.1.1.1/docs', pageLimit: 25, depthLimit: 3 }];
  for (let index = 0; index < 4; index += 1) {
    expect((await use(scope, provider, crawl)).results[0]).toMatchObject({ status: 'queued' });
    await work('quota-worker', provider);
    await work('quota-worker', provider);
    await work('quota-worker', provider);
  }
  expect((await use(scope, provider, crawl)).results[0]).toMatchObject({
    error: 'This agent reached its daily crawl page limit.',
  });
  const [row] =
    await sql`select count(*)::int as count from web_crawls where session_id = ${scope.sessionId}`;
  expect(row.count).toBe(4);
});

test('records unavailable when the endpoint has no crawl operation', async () => {
  const scope = await setup([WEB_CRAWL]);
  const unsupported = (() =>
    Promise.resolve(
      Response.json({ code: 'CLOUD_ONLY' }, { status: 501 }),
    )) as unknown as typeof fetch;
  await use(scope, unsupported, ['web_crawl', { url: 'https://1.1.1.1/docs' }]);
  await work('unsupported-worker', unsupported);
  expect(await crawlFor(scope)).toMatchObject({
    status: 'unavailable',
    reason: 'The configured Firecrawl endpoint does not support this operation.',
  });
});

test('caps distinct crawl citations across repeated and reordered provider polls', async () => {
  const scope = await setup([WEB_CRAWL]);
  const snapshots = [
    ['first', 'first'],
    ['second', 'first'],
    ['third', 'fourth'],
  ];
  const provider = ((_: URL, init: RequestInit) => {
    if (init.method === 'POST') return Promise.resolve(Response.json({ id: 'changing-job' }));
    const names = snapshots.shift()!;
    return Promise.resolve(
      Response.json({
        status: snapshots.length ? 'scraping' : 'completed',
        completed: 2,
        total: 2,
        data: names.map((name) => ({
          markdown: 'A public document.',
          metadata: { url: 'https://1.1.1.1/docs/' + name },
        })),
      }),
    );
  }) as typeof fetch;

  await use(scope, provider, ['web_crawl', { url: 'https://1.1.1.1/docs', pageLimit: 2 }]);
  await work('changing-worker', provider);
  for (let poll = 0; poll < 3; poll += 1) {
    await sql`update jobs set available_at = now() where payload->>'agentId' = ${scope.agentId}`;
    await work('changing-worker', provider);
  }
  expect(await crawlFor(scope)).toMatchObject({ status: 'completed' });
  const evidence =
    await sql`select url from web_citations where session_id = ${scope.sessionId} order by url`;
  expect(evidence.map(({ url }) => url)).toEqual([
    'https://1.1.1.1/docs/first',
    'https://1.1.1.1/docs/second',
  ]);
});

test('searches and page reads go to Treg first and fall back to Firecrawl', async () => {
  const scope = await setup([WEB_SEARCH, WEB_READ]);
  const page = 'https://1.1.1.1/docs';
  let treg: (path: string) => Response;
  const calls: string[] = [];
  const firecrawl = mockProvider(calls, 'complete');
  const provider = (async (input: string | URL, init: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== 'https://treg.to') return firecrawl(url, init);
    calls.push(url.pathname.replace('/call/', ''));
    return treg(url.pathname);
  }) as typeof fetch;
  const run = async (call: Call) => {
    calls.length = 0;
    const { results } = await use(scope, provider, call);
    return { result: results[0], calls: [...calls] };
  };
  const read: Call = ['web_read', { url: page }];
  process.env.TREG_API_KEY = 'fixture-treg-web';
  try {
    treg = (path) =>
      Response.json({
        output: path.includes('search')
          ? { results: [{ title: 'Hit', url: page, snippet: 'From Treg' }] }
          : { pages: [{ markdown: 'Read by Treg' }] },
      });
    expect(await run(['web_search', { query: 'public documentation' }])).toMatchObject({
      result: { untrustedResults: [{ url: page, excerpt: 'From Treg' }] },
      calls: ['treg.web.search:free'],
    });
    expect(await run(read)).toMatchObject({
      result: { untrustedResults: [{ url: page, content: 'Read by Treg' }] },
      calls: ['treg.web.extract:free'],
    });
    const usage =
      await sql`select result_status, charged_micro from treg_usage where agent_id = ${scope.agentId}`;
    expect([...usage]).toEqual([
      { result_status: 'completed', charged_micro: '0' },
      { result_status: 'completed', charged_micro: '0' },
    ]);

    // A call whose answer a crash lost is not made at Treg again.
    const [{ intentId }] = await sql<{ intentId: string }[]>`
      select intent_id as "intentId" from web_citations
      where agent_id = ${scope.agentId} and tool = ${WEB_READ}`;
    await sql`delete from web_citations where intent_id = ${intentId}`;
    const { session } = await loadSession(scope.sessionId);
    const context = { session, agent: { id: scope.agentId, enabledTools: [WEB_READ] } };
    const [tool] = (await researchTools(context as unknown as ToolContext)) as SessionTool[];
    if (tool.effect !== 'read') throw new Error('Expected a lookup');
    calls.length = 0;
    const repeat = { session, signal, intentId } as AuthorizedRun;
    await withProvider(provider, () => tool.execute({ url: page }, repeat));
    expect(calls).toEqual(['POST /v2/scrape']);

    treg = () => new Response(null, { status: 502 });
    expect(await run(read)).toMatchObject({
      result: { untrustedResults: [{ content: 'Documentation for a public topic.' }] },
      calls: ['treg.web.extract:free', 'POST /v2/scrape'],
    });

    // A paid call that never confirms its charge holds a little, not the whole limit.
    treg = (path) => new Response(null, { status: path.endsWith(':free') ? 429 : 502 });
    await sql`update agents set treg_daily_cents = 100 where id = ${scope.agentId}`;
    for (let n = 0; n < 2; n++)
      expect((await run(read)).calls).toEqual([
        'treg.web.extract:free',
        'treg.web.extract',
        'POST /v2/scrape',
      ]);
    const holds = await sql`select reserved_micro from treg_usage
      where agent_id = ${scope.agentId} and charged_micro is null`;
    expect(holds.map((hold) => hold.reserved_micro)).toEqual(['50000', '50000']);

    // PostgreSQL refuses NUL, which text from a PDF can contain.
    treg = () => Response.json({ output: { pages: [{ markdown: 'From\0 a PDF' }] } });
    expect((await run(read)).result).toMatchObject({
      untrustedResults: [{ content: 'From a PDF' }],
    });

    // Without money to spend, the paid endpoint is never tried.
    treg = () => new Response('{}', { status: 429 });
    await sql`update agents set treg_daily_cents = 0 where id = ${scope.agentId}`;
    expect((await run(read)).calls).toEqual(['treg.web.extract:free', 'POST /v2/scrape']);

    // With no Firecrawl to turn to, the agent hears why Treg could not help.
    process.env.FIRECRAWL_API_ORIGIN = '';
    expect(await run(read)).toMatchObject({
      result: { error: expect.stringContaining('no free calls left') },
      calls: ['treg.web.extract:free'],
    });
    process.env.FIRECRAWL_API_ORIGIN = testOrigin;

    treg = () =>
      new Response('{}', { status: 404, headers: { 'X-Treg-Error-Code': 'route_not_found' } });
    expect(await run(read)).toMatchObject({
      result: { error: 'This page does not exist.' },
      calls: ['treg.web.extract:free'],
    });
    expect((await run(['web_search', { query: 'public documentation' }])).calls).toEqual([
      'treg.web.search:free',
      'POST /v2/search',
    ]);
  } finally {
    process.env.FIRECRAWL_API_ORIGIN = testOrigin;
    process.env.TREG_API_KEY = '';
  }
});

test('Treg grants are agent-scoped and rechecked on dispatch, separately from key selection', async () => {
  const scope = await setup([WEB_READ]);
  const other = await setup([]);
  const operation = 'treg.companies.enrich';
  const keys: string[] = [];
  const fetchRequest = ((url: string, init: RequestInit) => {
    expect(url).toBe('https://treg.to/call/' + operation + ':free');
    keys.push(new Headers(init.headers).get('x-treg-token')!);
    return Promise.resolve(Response.json({ output: { name: 'Fixture company' } }));
  }) as typeof fetch;
  const lookup = async (agent = scope) =>
    (await use(agent, fetchRequest, ['treg_companies_enrich', { domain: 'example.com' }]))
      .results[0];
  process.env.TREG_API_KEY = 'fixture-treg-default';
  expect(await lookup()).toEqual({ error: 'There is no tool named treg_companies_enrich.' });
  await persistTregGrants(actor, scope.agentId, [operation]);
  expect(await lookup(other)).toHaveProperty('error');
  expect(await lookup()).toHaveProperty('untrustedResult');
  await persistResearchCredential('Treg', actor, scope.agentId, 'fixture-treg-agent');
  const [override] =
    await sql`select encrypted_key from agent_treg_credentials where agent_id = ${scope.agentId}`;
  expect(override.encrypted_key).toMatch(/^v2:/);

  // A worker that repeats the call after a crash neither asks the provider nor pays again.
  const [paid] = await sql<{ intentId: string }[]>`
    select intent_id as "intentId" from treg_usage where agent_id = ${scope.agentId}`;
  const repeat = async () => {
    const { session } = await loadSession(scope.sessionId);
    const context = { session, agent: { id: scope.agentId, enabledTools: [operation] } };
    const [tool] = (await tregTools(context as unknown as ToolContext)) as SessionTool[];
    if (tool.effect !== 'read') throw new Error('Expected a lookup');
    const run = { session, signal, intentId: paid.intentId } as AuthorizedRun;
    return (await withProvider(fetchRequest, () => tool.execute({ domain: 'example.com' }, run)))
      .result;
  };
  expect(await repeat()).toMatchObject({ status: 'completed', actionId: paid.intentId });
  await sql`update treg_usage set result_status = 'submitted' where intent_id = ${paid.intentId}`;
  expect(await repeat()).toEqual({
    error: 'This lookup was interrupted. It may have been charged.',
  });
  expect(keys).toHaveLength(1);
  expect(await lookup()).toHaveProperty('untrustedResult');
  await persistResearchCredential('Treg', actor, scope.agentId, null);
  expect(await lookup()).toHaveProperty('untrustedResult');
  // A spending limit of nothing leaves the free calls.
  await sql`update agents set treg_daily_cents = 0 where id = ${scope.agentId}`;
  expect(await lookup()).toHaveProperty('untrustedResult');
  await persistTregGrants(actor, scope.agentId, []);
  expect(await lookup()).toHaveProperty('error');
  const current = await loadPolicyContext(scope.agentId, actor);
  expect(current?.enabledTools).toEqual([WEB_READ]);
  expect(keys).toEqual([
    'fixture-treg-default',
    'fixture-treg-agent',
    'fixture-treg-default',
    'fixture-treg-default',
  ]);
});

test('a granted catalog job validates its contract, reserves cost, resumes once and returns its saved result', async () => {
  const scope = await setup([]);
  const endpoint = 'fixture.generate.' + scope.agentId;
  const descriptor = {
    id_from: 'task',
    poll: { endpoint: 'fixture.status', param: { name: 'task' } },
    status: { path: 'state', success: ['done'], failure: ['failed'] },
    result: { path: 'answer' },
  };
  const spec = {
    id: endpoint,
    provider: 'fixture',
    name: 'Fixture data export',
    method: 'POST',
    path: '/export',
    input: { body: { count: { type: 'integer', required: true, min: 1, max: 4 } } },
    async: descriptor,
  };
  let dispatched = 0;
  let receipts = 0;
  const previous = globalThis.fetch;
  process.env.TREG_API_KEY = 'fixture-catalog';
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === '/catalog/endpoints/' + endpoint)
        return Response.json({ endpoint: spec });
      expect(new Headers(init?.headers).get('x-treg-token')).toBe('fixture-catalog');
      if (url.pathname === '/call/' + endpoint) {
        dispatched++;
        if (dispatched === 1)
          expect(new Headers(init?.headers).get('x-treg-route-max-cost')).toBe('0.01');
        return Response.json(
          { task: 'task-1' },
          {
            headers: {
              'X-Treg-Async': 'yes',
              'X-Treg-Cost-Micro': '4000',
              'X-Treg-Call-Id': 'call-1',
            },
          },
        );
      }
      if (url.pathname === '/call/fixture.status') {
        expect(url.searchParams.get('task')).toBe('task-1');
        return Response.json({ state: 'done', answer: 'Finished export' });
      }
      if (url.pathname === '/calls/call-1') {
        if (++receipts === 1) return new Response(null, { status: 503 });
        return Response.json({ ledger: { charged_micro: 3500 } });
      }
      throw new Error('Unexpected request');
    },
    { preconnect: fetch.preconnect },
  ) as typeof fetch;
  try {
    const grant = await grantTregOperation(actor, {
      agentId: scope.agentId,
      revision: 1,
      source: 'catalog',
      endpoint,
      effect: 'lookup',
      method: 'POST',
      path: '/export',
    });
    expect(grant).toHaveProperty('message');
    await sql`update agents set treg_daily_cents=1 where id=${scope.agentId}`;
    const [id] = (await loadPolicyContext(scope.agentId, actor))!.enabledTools;
    const lookup = (count: number): Call => ['treg_lookup', { id, input: { body: { count } } }];
    const { results } = await act(
      sql,
      scope.sessionId,
      [
        ['treg_find', { query: 'export' }],
        ['treg_write', { id, input: {} }],
      ],
      [lookup(5), lookup(2)],
    );
    expect(results).toMatchObject([
      { total: 1, untrustedResults: [{ id, tool: 'treg_lookup' }] },
      { error: expect.any(String) },
      { error: 'Value outside the range for count' },
      { status: 'pending' },
    ]);
    const [usage] = await sql`select * from treg_usage where agent_id=${scope.agentId}`;
    expect(usage).toMatchObject({
      result_status: 'pending',
      reserved_micro: '4000',
      charged_micro: null,
      provider_call_id: 'call-1',
    });
    await sql`update jobs set available_at=now() where type=${TREG_RESULT_JOB} and payload->>'agentId'=${scope.agentId}`;
    const [job] = await claimJobs({
      workerId: 'fixture-treg-worker',
      types: [TREG_RESULT_JOB],
      limit: 1,
    });
    expect(await processTregResult(job, signal)).toHaveProperty('deferUntil');
    expect(
      (
        await sql`select result_status,charged_micro from treg_usage where intent_id=${usage.intent_id}`
      )[0],
    ).toMatchObject({ result_status: 'completed', charged_micro: null });
    expect(await processTregResult(job, signal)).toBeUndefined();
    await completeJob(job.id, 'fixture-treg-worker');
    const events = await inbox(sql, scope.sessionId, TREG_RESULT_JOB);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      source: 'external',
      body: expect.stringContaining(`action ${usage.intent_id}: completed.\n"Finished export"`),
    });
    const saved = await act(sql, scope.sessionId, [
      ['treg_result', { id, actionId: usage.intent_id }],
    ]);
    expect(saved.results[0]).toMatchObject({
      status: 'completed',
      untrustedResult: '"Finished export"',
    });
    expect(
      (await sql`select charged_micro from treg_usage where agent_id=${scope.agentId}`)[0]
        .charged_micro,
    ).toBe('3500');
    await sql`update agents set treg_daily_cents=0 where id=${scope.agentId}`;
    expect((await act(sql, scope.sessionId, [lookup(2)])).results[0]).toMatchObject({
      reasons: ['Treg spending limit reached.'],
    });
    expect(dispatched).toBe(1);

    // A job that died waiting for the provider does not leave the agent waiting too.
    await sql`update agents set treg_daily_cents=1 where id=${scope.agentId}`;
    const again = await act(sql, scope.sessionId, [lookup(3)]);
    expect(again.results[0]).toMatchObject({ status: 'pending' });
    await sql`update jobs set status='dead' where type=${TREG_RESULT_JOB}
      and payload->>'intentId'=${again.results[0].actionId as string}`;
    await reconcileTregResults();
    await reconcileTregResults();
    const outcomes = await inbox(sql, scope.sessionId, TREG_RESULT_JOB);
    expect(outcomes).toHaveLength(2);
    expect(outcomes[1].body).toContain('unconfirmed');
  } finally {
    globalThis.fetch = previous;
    await sql`delete from treg_operations where contract->>'endpoint'=${endpoint}`;
  }
});

test('a catalog lookup that Treg offers free is called free first, then paid within the limit', async () => {
  const scope = await setup([]);
  const endpoint = 'fixture.free.' + scope.agentId;
  const row = {
    id: endpoint,
    provider: 'fixture',
    name: 'Free data',
    method: 'GET',
    path: '/free',
  };
  let offered = false;
  let left = 1;
  const calls: string[] = [];
  const previous = globalThis.fetch;
  process.env.TREG_API_KEY = 'fixture-free';
  const provider = (async (input: string | URL) => {
    const { pathname } = new URL(String(input));
    if (pathname.startsWith('/catalog/'))
      return Response.json({ endpoint: { ...row, ...(offered && { daily_free: { limit: 30 } }) } });
    calls.push(pathname.replace('/call/' + endpoint, ''));
    if (pathname.endsWith(':free') && left-- < 1) return new Response('{}', { status: 429 });
    return Response.json(
      { answer: 1 },
      { headers: { 'X-Treg-Cost-Micro': pathname.endsWith(':free') ? '0' : '900' } },
    );
  }) as typeof fetch;
  globalThis.fetch = provider;
  try {
    // Granted before Treg made it free, so the stored contract does not say so.
    await grantTregOperation(actor, {
      agentId: scope.agentId,
      revision: 1,
      source: 'catalog',
      endpoint,
      effect: 'lookup',
      method: 'GET',
      path: '/free',
    });
    offered = true;
    const [id] = (await loadPolicyContext(scope.agentId, actor))!.enabledTools;
    for (let n = 0; n < 2; n++)
      expect(
        (await act(sql, scope.sessionId, [['treg_lookup', { id, input: {} }]])).results[0],
      ).toMatchObject({ status: 'completed' });
    expect(calls).toEqual([':free', ':free', '']);

    // At the limit the free calls go on, though the grant was saved before there were any.
    left = 1;
    await sql`update agents set treg_daily_cents = 0 where id = ${scope.agentId}`;
    const atLimit = await act(sql, scope.sessionId, [
      ['treg_lookup', { id, input: {} }],
      ['treg_lookup', { id, input: {} }],
    ]);
    expect(atLimit.results).toMatchObject([
      { status: 'completed' },
      { error: expect.stringContaining('no free calls left') },
    ]);
    expect(calls.slice(3)).toEqual([':free', ':free']);
    const charges =
      await sql`select charged_micro from treg_usage where agent_id=${scope.agentId} order by created_at`;
    expect(charges.map((charge) => charge.charged_micro)).toEqual(['0', '900', '0', '0']);
  } finally {
    globalThis.fetch = previous;
    await sql`delete from treg_operations where contract->>'endpoint'=${endpoint}`;
  }
});

test('a Treg write commits its hold before the provider sees the request', async () => {
  const scope = await setup([]);
  const endpoint = 'fixture.export.' + scope.agentId;
  const [control] = await sql`select paused from controls where id=1`;
  const prior = globalThis.fetch;
  const holds: string[] = [];
  process.env.TREG_API_KEY = 'fixture-write-only';
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === '/catalog/endpoints/' + endpoint)
        return Response.json({
          endpoint: {
            id: endpoint,
            provider: 'fixture',
            name: 'Export',
            method: 'POST',
            path: '/export',
          },
        });
      if (url.pathname !== '/call/' + endpoint) throw Error('Unexpected request');
      const [hold] =
        await sql`select reserved_micro from treg_usage where agent_id=${scope.agentId}`;
      holds.push(hold?.reserved_micro);
      throw Error('Response lost');
    },
    { preconnect: prior.preconnect },
  ) as typeof fetch;
  try {
    await sql`update controls set paused=false where id=1`;
    await sql`update agents set treg_daily_cents=2, lifecycle='live' where id=${scope.agentId}`;
    await grantTregOperation(actor, {
      agentId: scope.agentId,
      revision: 1,
      source: 'catalog',
      endpoint,
      effect: 'write',
      method: 'POST',
      path: '/export',
    });
    const [id] = (await loadPolicyContext(scope.agentId, actor))!.enabledTools;
    const { results } = await act(sql, scope.sessionId, [['treg_write', { id, input: {} }]]);
    expect(results[0]).toMatchObject({ status: 'queued' });
    const [job] = await claimJobs({
      workerId: 'fixture-write-worker',
      types: [CHANNEL_OUTBOUND_JOB],
      limit: 1,
    });
    await processOutboundJob(job, signal);
    expect(holds).toEqual(['20000']);
    expect(
      (
        await sql`select result_status,charged_micro from treg_usage where agent_id=${scope.agentId}`
      )[0],
    ).toMatchObject({ result_status: 'unconfirmed', charged_micro: null });
    await completeJob(job.id, 'fixture-write-worker');
    expect(await inbox(sql, scope.sessionId, 'action.not_sent')).toHaveLength(1);
  } finally {
    globalThis.fetch = prior;
    await sql`update controls set paused=${control.paused} where id=1`;
    await sql`delete from treg_operations where contract->>'endpoint'=${endpoint}`;
  }
});
