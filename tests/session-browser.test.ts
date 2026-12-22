import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import postgres from 'postgres';

import './shim-server-only';

import { builtInSiteRules, openWebRules } from '@/lib/browser/sites';
import { budgetDefaults } from '@/lib/budgets';
import { closeDb, db } from '@/lib/db';
import { claimJobs, completeJob } from '@/lib/queue/jobs';
import { startEgressProxy } from '@/lib/runtime/browser/egress';
import { useTestBrowserNetwork } from '@/lib/runtime/browser/session';
import { channelOutboundJobTypes } from '@/lib/runtime/channels/registry';
import { processOutboundJob } from '@/lib/runtime/outbound/process';
import { encryptCredential } from '@/lib/runtime/secrets';
import { type EngineOptions, runSession } from '@/lib/runtime/sessions/engine';
import { postToMission } from '@/lib/runtime/sessions/store';
import { browserSiteFor, browserTools } from '@/lib/runtime/sessions/tools/browser';
import { SESSION_JOB_TYPE } from '@/lib/runtime/sessions/types';
import { persistLifecycle } from '@/lib/server/lifecycle-mutations';
import { reviewProposedAction } from '@/lib/server/policy-mutations';
import { startTestSession } from '@/lib/server/sessions';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
process.env.DATABASE_URL = databaseUrl;
process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);

const sql = postgres(databaseUrl);
const actor = 'session-browser@example.test';
const workerId = 'session-browser';
const agentIds: string[] = [];
const writes: string[] = [];
let certDir: string;
let fixture: ReturnType<typeof Bun.serve>;
let proxy: Awaited<ReturnType<typeof startEgressProxy>>;
let pausedBefore: boolean;

const forum = `<!doctype html><title>Forum</title><h1>Forum of hidden page text</h1>
<button onclick="fetch('/vote', { method: 'POST', body: 'id=1' })">Upvote</button>
<form method="post" action="/comment"><input aria-label="Reply text" name="text">
<button>Reply</button></form>`;

beforeAll(async () => {
  certDir = mkdtempSync(join(tmpdir(), 'orbit-session-browser-'));
  const openssl = Bun.spawnSync(
    [
      ...'openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=example.com'.split(' '),
      ...'-addext subjectAltName=DNS:example.com -keyout key.pem -out cert.pem'.split(' '),
    ],
    { cwd: certDir },
  );
  if (openssl.exitCode !== 0) throw new Error(openssl.stderr.toString());
  fixture = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    tls: {
      cert: readFileSync(join(certDir, 'cert.pem'), 'utf8'),
      key: readFileSync(join(certDir, 'key.pem'), 'utf8'),
    },
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (request.method === 'GET')
        return new Response(forum, { headers: { 'content-type': 'text/html' } });
      writes.push(`${pathname} ${await request.text()}`);
      return Response.json({ ok: true });
    },
  });
  const port = fixture.port!;
  proxy = await startEgressProxy((host, requested) =>
    Promise.resolve(
      requested === 443 && host === 'example.com' ? [{ host: '127.0.0.1', port }] : null,
    ),
  );
  await useTestBrowserNetwork({ proxy: proxy.url });
  pausedBefore = (await sql`SELECT paused FROM controls WHERE id=1`)[0]!.paused;
  await sql`UPDATE controls SET paused=false WHERE id=1`;
});

afterAll(async () => {
  await sql`UPDATE controls SET paused=${pausedBefore} WHERE id=1`;
  await useTestBrowserNetwork(undefined);
  proxy?.close();
  await fixture?.stop(true);
  rmSync(certDir, { recursive: true, force: true });
  // Stopping an agent ends its sessions and cancels their jobs, so nothing here stays claimable.
  for (const id of agentIds) await persistLifecycle(actor, id, 'stopped');
  await sql.end();
  await closeDb();
});

async function seed(writeMode: 'read' | 'ask' | 'full') {
  const id = randomUUID();
  agentIds.push(id);
  const budgets = { ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null };
  await sql`INSERT INTO agents(id, name, mission, lifecycle, budgets, enabled_tools)
    VALUES (${id}, 'Browsing', 'Fixture', 'live', ${sql.json(budgets)},
      '["browser.task","browser.submit"]')`;
  const [version] = await sql`
    INSERT INTO agent_configurations(agent_id, version, config, actor)
    SELECT ${id}, 1, config || '{"name":"Browsing"}', 'test' FROM templates WHERE id='support'
    RETURNING id`;
  await sql`INSERT INTO agent_credentials VALUES (${id}, ${encryptCredential(id, 'fixture')})`;
  await sql`INSERT INTO browser_sites (agent_id, domain, home_url, write_mode, writes_per_hour)
    VALUES (${id}, 'example.com', 'https://example.com/', ${writeMode}, 10)`;
  return { id, versionId: version!.id as string };
}

async function wakeMission(agentId: string, body = 'Look at the forum') {
  const key = randomUUID();
  await db().transaction((tx) =>
    postToMission(tx, agentId, { key, source: 'orbit', type: 'note', body }),
  );
  const [row] =
    await sql`SELECT id FROM agent_sessions WHERE agent_id=${agentId} AND kind='mission'`;
  return row!.id as string;
}

type Call = [name: string, input: unknown];
type Step = Call[] | ((prompt: string) => Call[]);

/** An OpenRouter stand-in that makes the scripted calls and keeps every request body. */
function model(steps: Step[]) {
  const requests: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith('https://openrouter.ai/')) throw new Error(`Unexpected request: ${url}`);
    const quoted = /models\/(.+)\/endpoints$/.exec(url);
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
    const body = init?.body as string;
    requests.push(body);
    const next = steps.shift();
    if (!next) throw new Error('The model was called more often than expected.');
    const calls = typeof next === 'function' ? next(body) : next;
    return Response.json({
      id: randomUUID(),
      object: 'chat.completion',
      created: 0,
      model: 'fixture',
      choices: [
        {
          index: 0,
          finish_reason: calls.length ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant',
            content: calls.length ? null : 'Done.',
            tool_calls: calls.length
              ? calls.map(([name, value], index) => ({
                  id: `call_${index}`,
                  type: 'function',
                  function: { name, arguments: JSON.stringify(value) },
                }))
              : undefined,
          },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.001 },
    });
  }) as typeof fetch;
  return { requests, fetchImpl };
}

/** Everything the browser model asks OpenRouter goes to this script; nothing leaves the machine. */
async function withBrowserModel<T>(steps: Step[], work: () => Promise<T>) {
  const browser = model(steps);
  const spy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(browser.fetchImpl, { preconnect: fetch.preconnect }),
  );
  try {
    return { value: await work(), requests: browser.requests };
  } finally {
    spy.mockRestore();
  }
}

/** The number the newest observation gives an element. */
const ref = (prompt: string, label: string) => {
  const found = [...prompt.matchAll(new RegExp(`\\[(\\d+)\\][^\\\\\\[]*${label}`, 'g'))].at(-1);
  if (!found) throw new Error(`No ${label} in: ${prompt.slice(-1500)}`);
  return Number(found[1]);
};

async function sessionJob(sessionId: string) {
  await sql`UPDATE jobs SET available_at=now(), status='pending', claimed_by=null,
    claim_expires_at=null WHERE id=(SELECT job_id FROM agent_sessions WHERE id=${sessionId})`;
  const jobs = await claimJobs({
    workerId,
    types: [SESSION_JOB_TYPE],
    leaseMs: 600_000,
    limit: 50,
  });
  const job = jobs.find(({ payload }) => payload.sessionId === sessionId);
  if (!job) throw new Error('The session has no job due.');
  return job;
}

async function turn(sessionId: string, steps: Step[], signal = new AbortController().signal) {
  const mission = model(steps);
  const loadTools: EngineOptions['loadTools'] = async (context) => {
    const tools = await browserTools(context);
    if ('close' in tools) throw new Error('The browser tools hold nothing open.');
    return { tools, close: () => Promise.resolve() };
  };
  const job = await sessionJob(sessionId);
  await runSession(job, signal, { fetchImpl: mission.fetchImpl, loadTools });
  if (!signal.aborted) await completeJob(job.id, workerId);
  return mission.requests;
}

const task: Call = ['browser_task', { site: 'example.com', goal: 'Read the front page.' }];
const finish: Call = ['finish', { status: 'done', summary: 'Read it.', findings: 'One thread.' }];

test('a delegated task returns only its report, spends the agent’s budget and shows its steps', async () => {
  const agent = await seed('read');
  const mission = await wakeMission(agent.id);
  const { value: requests, requests: browser } = await withBrowserModel(
    [[['observe', {}]], [finish]],
    () => turn(mission, [[task], []]),
  );
  expect(browser.join()).toContain('hidden page text');
  expect(requests[1]).toContain('One thread.');
  expect(requests.join()).not.toContain('hidden page text');
  expect(requests.join()).not.toContain('image');

  const steps =
    await sql`SELECT run_id, agent_session_id FROM browser_steps WHERE agent_id=${agent.id}`;
  expect(steps.length).toBeGreaterThan(1);
  expect(steps.every((step) => step.agent_session_id === mission && !step.run_id)).toBe(true);
  const [usage] =
    await sql`SELECT requests FROM usage_counters WHERE agent_id=${agent.id} AND period='day'`;
  // Two of the mission, two of the browser, and the lookup itself.
  expect(usage!.requests).toBeGreaterThanOrEqual(4);
  expect(
    await sql`SELECT 1 FROM browser_leases WHERE agent_id=${agent.id}
    AND expires_at > now()`,
  ).toHaveLength(0);
}, 60_000);

test('a task stopped with its worker ends its browser and is not repeated afterwards', async () => {
  const agent = await seed('full');
  const mission = await wakeMission(agent.id);
  const worker = new AbortController();
  writes.length = 0;
  await withBrowserModel(
    [
      (prompt) => [['click', { ref: ref(prompt, 'Upvote') }]],
      () => {
        worker.abort(new Error('The worker is stopping.'));
        throw worker.signal.reason;
      },
    ],
    () => turn(mission, [[task]], worker.signal),
  );
  expect(writes).toEqual(['/vote id=1']);
  const { value: requests, requests: browser } = await withBrowserModel([], () =>
    turn(mission, [[]]),
  );
  expect(browser).toHaveLength(0);
  expect(requests[0]).toContain('may or may not have taken effect');
  expect(writes).toEqual(['/vote id=1']);
}, 60_000);

test('a practice session may read a full-control site but never change it', async () => {
  const agent = await seed('full');
  const started = await startTestSession(actor, agent.id, agent.versionId, {
    text: 'Upvote the thread',
    from: 'administrator',
  });
  if ('error' in started) throw new Error(started.error);
  writes.length = 0;
  const { value: requests } = await withBrowserModel(
    [(prompt) => [['click', { ref: ref(prompt, 'Upvote') }]], [finish]],
    () => turn(started.sessionId, [[task], []]),
  );
  expect(requests[1]).toContain('One thread.');
  expect(writes).toEqual([]);
}, 60_000);

test('an action on an Ask-first site waits, is carried out once after approval and reports back', async () => {
  const agent = await seed('ask');
  const mission = await wakeMission(agent.id);
  const submit: Call = [
    'browser_submit',
    {
      site: 'example.com',
      kind: 'action',
      target: 'https://example.com/',
      text: 'Agreed.',
      summary: 'Reply to the thread',
    },
  ];
  await turn(mission, [[submit], []]);
  const intents = await sql`SELECT * FROM action_intents
    WHERE agent_id=${agent.id} AND action_type='browser.submit'`;
  expect(intents).toHaveLength(1);
  expect(intents[0]).toMatchObject({ review_status: 'pending', session_id: mission });
  expect(
    await reviewProposedAction(actor, agent.id, intents[0]!.id as string, 'approved'),
  ).toHaveProperty('message');

  writes.length = 0;
  const [job] = (
    await claimJobs({ workerId, types: channelOutboundJobTypes(), leaseMs: 600_000, limit: 20 })
  ).filter(({ payload }) => payload.agentId === agent.id);
  expect(job).toBeDefined();
  await withBrowserModel(
    [
      (prompt) => [['type_approved_text', { ref: ref(prompt, 'Reply text') }]],
      (prompt) => [['ready', { ref: ref(prompt, 'Reply(?! text)') }]],
      [],
    ],
    async () => {
      await processOutboundJob(job!, new AbortController().signal);
      // The same job after a crash before it was acknowledged.
      await processOutboundJob(job!, new AbortController().signal);
    },
  );
  await completeJob(job!.id, workerId);
  expect(writes).toEqual(['/comment text=Agreed.']);
  const [outbound] =
    await sql`SELECT status FROM outbound_actions WHERE intent_id=${intents[0]!.id}`;
  expect(outbound!.status).toBe('sent');
  const events =
    await sql`SELECT body FROM session_inbox WHERE session_id=${mission} ORDER BY created_at`;
  expect(events.at(-1)!.body).toContain(intents[0]!.id);
  expect(
    await sql`SELECT 1 FROM browser_steps WHERE intent_id=${intents[0]!.id}
      AND agent_session_id=${mission}`,
  ).not.toHaveLength(0);
}, 60_000);

test('an agent with no sites of its own reads public pages, and reports before its steps run out', async () => {
  const agent = await seed('read');
  await sql`DELETE FROM browser_sites WHERE agent_id=${agent.id}`;
  const mission = await wakeMission(agent.id);
  const look: Step = [['observe', {}]];
  const { value: requests, requests: browser } = await withBrowserModel(
    [...Array.from({ length: 39 }, () => look), [finish]],
    () =>
      turn(mission, [
        [['browser_task', { site: 'https://www.example.com/', goal: 'Read the front page.' }]],
        [],
      ]),
  );
  expect(requests[0]).toContain('any other public page, signed out');
  expect(requests[1]).toContain('One thread.');
  expect(browser[0]).toContain('Start at https://www.example.com/.');
  // The page is the same at every step, so its text is sent once more, not 39 times.
  expect(browser.at(-1)!.split('hidden page text').length - 1).toBeLessThanOrEqual(3);
  const last = JSON.parse(browser.at(-1)!) as { tools: { function: { name: string } }[] };
  expect(last.tools.map((tool) => tool.function.name)).toEqual(['finish']);
}, 60_000);

test('a site an agent names is its own when it has it, and a public page otherwise', () => {
  const forum = { ...openWebRules, key: 'example.com', domains: ['example.com'] };
  const reach = { sites: [forum, builtInSiteRules('x')], openWeb: true };
  expect(browserSiteFor('https://forum.example.com/a', reach)).toEqual({ site: 'example.com' });
  expect(browserSiteFor('twitter.com', reach)).toEqual({ site: 'x' });
  expect(browserSiteFor('web', reach)).toEqual({ site: 'web' });
  expect(browserSiteFor('reddit', reach)).toEqual({ site: 'web', start: 'https://reddit.com/' });
  expect(browserSiteFor('www.iana.org/Docs', reach)).toEqual({
    site: 'web',
    start: 'https://www.iana.org/Docs',
  });
  const closed = { ...reach, openWeb: false };
  expect(browserSiteFor('iana.org', closed)).toEqual({ site: 'iana.org' });
});
