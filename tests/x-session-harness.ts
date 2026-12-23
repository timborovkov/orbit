import { spyOn } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { budgetDefaults } from '@/lib/budgets';
import { db } from '@/lib/db';
import { claimJobs, enqueueJob, releaseClaim } from '@/lib/queue/jobs';
import { processOutboundJob } from '@/lib/runtime/outbound/process';
import { CHANNEL_OUTBOUND_JOB } from '@/lib/runtime/outbound/types';
import { encryptCredential, encryptSecret } from '@/lib/runtime/secrets';
import { runSession } from '@/lib/runtime/sessions/engine';
import { createSession, ensureMission, postEvent } from '@/lib/runtime/sessions/store';
import { processXMentions } from '@/lib/runtime/x/mentions';
import { xReplySecretSubject } from '@/lib/runtime/x/oauth';
import { X_MENTIONS_JOB } from '@/lib/runtime/x/types';
import { persistLifecycle } from '@/lib/server/lifecycle-mutations';
import { recordConsent } from '@/lib/server/policy-mutations';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
process.env.DATABASE_URL = databaseUrl;
process.env.APP_URL = 'http://localhost:3000';
process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
process.env.X_BEARER_TOKEN = 'fixture-app-token';

export const sql = postgres(databaseUrl);
export const admin = 'admin@example.test';
export const worker = 'x-fixture-worker';
export const signal = new AbortController().signal;
const agentIds: string[] = [];

type Answer = (url: URL, body: unknown, method: string, token: string | null) => unknown;
/** The X fixture: what it received since the test began, and what it answers. */
export const xApi = {
  requests: [] as { method: string; url: URL; body: unknown; token: string | null }[],
  answer: (() => ({ data: [], meta: {} })) as Answer,
};
const fixtureFetch = Object.assign(
  async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    // A tool that looks at images asks the model itself.
    if (!['api.x.com', 'openrouter.ai'].includes(url.hostname))
      throw new Error(`Unexpected request to ${url.hostname}`);
    const text = init?.body ? await new Response(init.body).text() : '';
    const body: unknown = text.startsWith('{') ? JSON.parse(text) : text || undefined;
    const method = init?.method ?? 'GET';
    const token = new Headers(init?.headers).get('authorization')?.replace('Bearer ', '') ?? null;
    xApi.requests.push({ method, url, body, token });
    const reply = await xApi.answer(url, body, method, token);
    return reply instanceof Response ? reply : Response.json(reply);
  },
  { preconnect: () => undefined },
);

let restore = () => Promise.resolve();
/** Answer for X, and let agents send, while the tests of one file run. */
export async function start() {
  const [controls] = await sql`SELECT paused FROM controls WHERE id=1`;
  await sql`UPDATE controls SET paused=false WHERE id=1`;
  const provider = spyOn(globalThis, 'fetch').mockImplementation(fixtureFetch);
  restore = async () => {
    provider.mockRestore();
    await sql`UPDATE controls SET paused=${controls.paused} WHERE id=1`;
  };
}

export function resetXApi() {
  xApi.requests = [];
  xApi.answer = () => ({ data: [], meta: {} });
}

export async function finish() {
  for (const id of agentIds.splice(0)) {
    await persistLifecycle(admin, id, 'stopped');
    // An X account connects to one agent at a time.
    await sql`DELETE FROM x_reply_credentials WHERE agent_id=${id}`;
    await sql`DELETE FROM jobs WHERE payload->>'agentId'=${id} AND status IN ('pending','claimed')`;
  }
  await restore();
}

let accounts = Number(String(Date.now()).slice(-9));
export async function seed({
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
export type Agent = Awaited<ReturnType<typeof seed>>;

const missionOf = async (agent: Agent) => {
  const id = await db().transaction((tx) => ensureMission(tx, agent.id));
  if (!id) throw new Error('The agent has no configuration.');
  return id;
};
const plain = <T extends object>(rows: Iterable<T>) => [...rows].map((row) => ({ ...row }));
export const inbox = async (agent: Agent) =>
  plain(
    await sql<{ key: string; type: string; source: string; body: string }[]>`
    SELECT i.key,i.type,i.source,i.body FROM session_inbox i JOIN agent_sessions s ON s.id=i.session_id
    WHERE s.agent_id=${agent.id} AND i.type<>'message'
    ORDER BY i.created_at,i.id`,
  );
export const readsToday = async (agent: Agent) => {
  const [usage] = await sql<{ x_reads: number }[]>`
    SELECT x_reads FROM usage_counters WHERE agent_id=${agent.id} AND period='day'`;
  return usage?.x_reads ?? 0;
};
export const consent = (agent: Agent, author: string) =>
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
export async function call(agent: Agent, tool: string, input: unknown, session?: string) {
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

export const testSession = (agent: Agent) =>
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

export const intents = async (agent: Agent) =>
  plain(await sql`SELECT * FROM action_intents WHERE agent_id=${agent.id} ORDER BY created_at`);

/** Do what the worker does with the agent's next delivery. */
export async function deliver(agent: Agent) {
  await sql`UPDATE jobs SET available_at=now() - interval '1 second',priority=1000000 WHERE type=${CHANNEL_OUTBOUND_JOB}
    AND status='pending' AND payload->>'outboundId' IN (SELECT id::text FROM outbound_actions WHERE agent_id=${agent.id})`;
  for (const job of await claimJobs({
    workerId: worker,
    types: [CHANNEL_OUTBOUND_JOB],
    limit: 50,
  }))
    if (job.payload.agentId !== agent.id || (await processOutboundJob(job, signal))?.deferUntil)
      await releaseClaim(job.id, worker);
  const [sent] =
    await sql`SELECT * FROM outbound_actions WHERE agent_id=${agent.id} ORDER BY created_at DESC LIMIT 1`;
  return sent;
}

/** A claimed job of this type, as the worker hands it to its handler. */
export async function check(agent: Agent, type: string) {
  await db().transaction((tx) =>
    enqueueJob(tx, {
      type,
      payload: { agentId: agent.id, connectionId: agent.connectionId },
      maxAttempts: 20,
      priority: 1_000_000,
    }),
  );
  const [job] = await claimJobs({ workerId: worker, types: [type] });
  return job;
}

// X post ids carry their time.
let postIds = BigInt(Date.now() - 1_288_834_974_657) << 22n;
export const newId = () => String(++postIds);
export const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

export function xPost(id: string, author: string, text: string, extra: object = {}) {
  return {
    id,
    author_id: author,
    conversation_id: id,
    text,
    created_at: minutesAgo(10),
    ...extra,
  };
}
export const user = (id: string, username = `user${id.slice(-6)}`) => ({
  id,
  username,
  name: 'A person',
  protected: false,
});
export const mentions = (agent: Agent) => ({ entities: { mentions: [{ id: agent.account }] } });

/** A post that mentions the account, received through the regular check. */
export async function receiveMention(agent: Agent, author: string, text = 'What do you think?') {
  const id = newId();
  xApi.answer = () => ({
    data: [xPost(id, author, `@orbit_fixture ${text}`, mentions(agent))],
    includes: { users: [user(author)] },
    meta: {},
  });
  await processXMentions(await check(agent, X_MENTIONS_JOB), signal);
  return id;
}

/** A post the agent found by itself. */
export async function findPost(agent: Agent, author: string, extra: object = mentions(agent)) {
  const id = newId();
  xApi.answer = () => ({
    data: [xPost(id, author, 'Which tool keeps a work history?', extra)],
    includes: { users: [user(author)] },
    meta: {},
  });
  await call(agent, 'x_search_posts', { query: `"work history" ${id}` });
  return id;
}

/** X accepts everything and reports the post that a reply is checked against. */
export function acceptWrites(agent: Agent, author: string) {
  xApi.answer = (url, body) => {
    if (body) return { data: { id: newId() } };
    const id = url.pathname.split('/').at(-1) ?? '';
    return { data: { id, author_id: author, ...mentions(agent) } };
  };
}
