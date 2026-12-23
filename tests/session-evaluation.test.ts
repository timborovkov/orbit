import { afterAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';
import { z } from 'zod';

import './shim-server-only';

import { closeDb } from '@/lib/db';
import {
  getTestSpans,
  installTestTelemetry,
  resetTestTelemetry,
} from '@/lib/observability/telemetry';
import {
  continueEvaluation,
  reconcileEvaluations,
  saveEvaluationCase,
  startEvaluationComparison,
} from '@/lib/runtime/evaluation';
import { runSession } from '@/lib/runtime/sessions/engine';
import { loadTools } from '@/lib/runtime/sessions/tools';
import { evaluationTools } from '@/lib/runtime/sessions/tools/evaluation';
import { type SessionTool, sessionTool } from '@/lib/runtime/sessions/types';
import { hashContract } from '@/lib/runtime/treg/catalog';
import type { RecordedResult } from '@/lib/schema';
import { persistLifecycle } from '@/lib/server/lifecycle-mutations';
import { messageTestSession, startTestSession } from '@/lib/server/sessions';

import {
  drainSessions,
  type ModelRequest,
  type Reply,
  said,
  scriptedModel,
  seedAgent,
} from './session-fixtures';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
process.env.DATABASE_URL = databaseUrl;
process.env.APP_URL = 'http://localhost:3000';
process.env.AUTH_DISABLED = 'false';
process.env.ORBIT_ADMIN_EMAIL = 'admin@example.com';
process.env.ORBIT_ADMIN_PASSWORD = 'test-only-password-123456';
process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);

const sql = postgres(databaseUrl);
const agentIds: string[] = [];
const actor = 'evaluations@example.com';

afterAll(async () => {
  for (const id of agentIds) await persistLifecycle(actor, id, 'stopped');
  await sql.end();
  await closeDb();
});

async function seed(options: Parameters<typeof seedAgent>[1] = { versions: 2 }) {
  const agent = await seedAgent(sql, options);
  agentIds.push(agent.id);
  return agent;
}

let reached = 0;
/** A read and a write that count every time they would reach a service. */
const service: SessionTool[] = [
  sessionTool({
    name: 'web_read',
    description: 'Read a page.',
    effect: 'read',
    input: z.object({ url: z.string() }),
    action: () => ({ type: 'web.search' }),
    execute: () => {
      reached++;
      return Promise.resolve({ result: { page: 'Prices start at 10.' } });
    },
  }),
  sessionTool({
    name: 'publish',
    description: 'Publish a text.',
    effect: 'write',
    input: z.object({ text: z.string() }),
    action: ({ text }) => ({ type: 'x.post', payload: { draft: text } }),
    execute: () => {
      reached++;
      return Promise.resolve({ result: { published: true } });
    },
  }),
];

async function work(
  agentId: string,
  reply: (request: ModelRequest) => Reply,
  recorded?: RecordedResult[],
) {
  const model = scriptedModel(reply);
  await drainSessions(sql, agentId, async (job) => {
    await runSession(job, new AbortController().signal, {
      fetchImpl: model.fetchImpl,
      loadTools: async (context) => {
        const box = await loadTools(context);
        return {
          ...box,
          tools: [...box.tools, ...(recorded ? evaluationTools(service, recorded) : service)],
        };
      },
    });
    await continueEvaluation(job.payload.sessionId as string);
  });
  return model.requests;
}

async function compare(
  agent: { id: string; versionIds: string[] },
  source: Parameters<typeof saveEvaluationCase>[0]['source'],
) {
  const saved = await saveEvaluationCase({ actor, agentId: agent.id, title: 'Case', source });
  if ('error' in saved) throw new Error(saved.error);
  const started = await startEvaluationComparison({
    actor,
    agentId: agent.id,
    caseId: saved.caseId,
    leftConfigurationId: agent.versionIds[0],
    rightConfigurationId: agent.versionIds[1],
  });
  if ('error' in started) throw new Error(started.error);
  return { caseId: saved.caseId, comparisonId: started.comparisonId };
}
const comparison = async (id: string) =>
  (await sql`SELECT * FROM evaluation_comparisons WHERE id=${id}`)[0];
const texts = async (sessionId: string) =>
  (
    await sql`SELECT message FROM session_entries WHERE session_id=${sessionId} AND kind='assistant' ORDER BY seq`
  ).map(({ message }) => JSON.stringify(message.content));

test('a saved try gives each version the same events and recorded results, and reaches no service', async () => {
  const agent = await seed();
  const started = await startTestSession(actor, agent.id, agent.versionIds[0], {
    text: 'What does it cost?',
    from: 'external',
  });
  if ('error' in started) throw new Error(started.error);
  const answers = (request: ModelRequest): Reply => {
    const seen = said(request);
    if (!seen.includes('web_read')) return { calls: [['web_read', { url: 'https://a.test' }]] };
    if (!seen.includes('publish')) return { calls: [['publish', { text: 'Ten!' }]] };
    return { text: 'It costs ten.' };
  };
  reached = 0;
  await sql`UPDATE agents SET enabled_tools='["web.search","x.post"]' WHERE id=${agent.id}`;
  await work(agent.id, answers);
  expect(reached).toBe(1);

  const { caseId, comparisonId } = await compare(agent, { sessionId: started.sessionId });
  const [saved] = await sql`SELECT * FROM evaluation_cases WHERE id=${caseId}`;
  expect(saved.events).toEqual([
    { source: 'external', type: 'test.event', body: 'What does it cost?' },
  ]);
  // The suppressed post is not a result to hand out again.
  expect(saved.tool_fixtures).toEqual([
    {
      tool: 'web_read',
      inputHash: hashContract({ url: 'https://a.test' }),
      input: { url: 'https://a.test' },
      output: { page: 'Prices start at 10.' },
    },
  ]);

  const requests = await work(agent.id, answers, saved.tool_fixtures as RecordedResult[]);
  expect(reached).toBe(1);
  expect(requests.some((request) => said(request).includes('Prices start at 10.'))).toBe(true);
  const result = await comparison(comparisonId);
  expect(result).toMatchObject({ status: 'completed', error: null, left_run_id: null });
  const sides = await sql`SELECT * FROM agent_sessions WHERE id IN
    (${result.left_session_id}, ${result.right_session_id})`;
  expect(new Set(sides.map((side) => side.configuration_id))).toEqual(new Set(agent.versionIds));
  for (const side of sides) {
    expect(side).toMatchObject({ kind: 'evaluation', simulated: true, status: 'ended' });
    expect(Number(side.spend_micros)).toBeGreaterThan(0);
    const [intent] = await sql`SELECT decision, payload FROM action_intents
      WHERE session_id=${side.id} AND action_type='x.post'`;
    expect(intent).toMatchObject({ decision: 'suppressed', payload: { draft: 'Ten!' } });
  }
});

test('later events follow once the agent has finished, and its own sleep counts as finished', async () => {
  const agent = await seed();
  const started = await startTestSession(actor, agent.id, agent.versionIds[0], {
    text: 'First question',
    from: 'external',
  });
  if ('error' in started) throw new Error(started.error);
  await work(agent.id, () => ({ text: 'Fine.' }));
  await messageTestSession(agent.id, started.sessionId, {
    text: 'Second question',
    from: 'administrator',
  });
  await work(agent.id, () => ({ text: 'Fine.' }));

  const { comparisonId } = await compare(agent, { sessionId: started.sessionId });
  await work(agent.id, (request) =>
    said(request).includes('Second question')
      ? { text: 'Second answer' }
      : { calls: [['sleep', { minutes: 60, reason: 'Wait for more' }]] },
  );
  const result = await comparison(comparisonId);
  expect(result.status).toBe('completed');
  for (const id of [result.left_session_id, result.right_session_id]) {
    const said = await texts(id);
    expect(said).toHaveLength(2);
    expect(said[1]).toContain('Second answer');
    const [{ due }] = await sql`SELECT count(*)::int AS due FROM jobs j JOIN agent_sessions s
      ON s.job_id = j.id WHERE s.id = ${id}`;
    expect(due).toBe(0);
  }
});

test('both versions read one snapshot of what the agent remembers, without facts about a person', async () => {
  const agent = await seed();
  const remember = async (kind: string, fact: string, key: string) => {
    const [run] = await sql`INSERT INTO simulation_runs
      (agent_id, configuration_id, input, origin, channel, actor, result, expires_at, status)
      VALUES (${agent.id}, ${agent.versionIds[0]}, 'x', 'channel', 'fixture', 'test', '{}', now(), 'completed')
      RETURNING id`;
    const [source] = await sql`INSERT INTO source_events
      (agent_id, provider, provider_event_id, payload, text, run_id)
      VALUES (${agent.id}, 'fixture', ${key}, '{}', ${fact}, ${run.id}) RETURNING id`;
    await sql`INSERT INTO agent_memories (agent_id, subject_kind, subject, topic, identity_key, fact,
        quote, run_id, source_kind, source_id, source_at, person_field, person_value)
      VALUES (${agent.id}, ${kind}, 'Shipping', 'Norway', ${key}, ${fact}, ${fact}, ${run.id}, 'event',
        ${source.id}, now(), ${kind === 'person' ? 'company' : null}, ${kind === 'person' ? 'Acme' : null})`;
  };
  await remember('project', 'Shipping to Norway takes nine days.', 'one');
  await remember('person', 'Kari ships to Norway for Acme.', 'two');
  const { comparisonId } = await compare(agent, { text: 'Do you ship to Norway?' });
  const { left_session_id: left, right_session_id: right } = await comparison(comparisonId);
  const sides =
    await sql`SELECT memory_snapshot FROM agent_sessions WHERE id IN (${left}, ${right})`;
  expect(sides).toHaveLength(2);
  expect(sides[0]).toEqual(sides[1]);
  expect(sides[0].memory_snapshot).toMatchObject([
    { subjectKind: 'project', topic: 'Norway', fact: 'Shipping to Norway takes nine days.' },
  ]);

  const requests = await work(agent.id, (request) =>
    said(request).includes('search_memory')
      ? { text: 'Nine days.' }
      : { calls: [['search_memory', { query: 'Norway' }]] },
  );
  const recalled = requests.map(said).filter((text) => text.includes('takes nine days'));
  expect(recalled).toHaveLength(2);
  expect(recalled.join()).not.toContain('Kari');
});

test('an evaluation sees only the reminders that stood when its case happened', async () => {
  const agent = await seed();
  const [thread] =
    await sql`INSERT INTO email_threads(agent_id, provisional) VALUES (${agent.id}, false) RETURNING id`;
  const [message] =
    await sql`INSERT INTO email_messages(agent_id, resend_email_id, event, sender, subject, received_at, ingested_at, thread_id, body)
    VALUES (${agent.id}, ${randomUUID()}, '{}', 'ada@example.test', 'Export', now() - interval '1 hour', now() - interval '1 hour', ${thread.id}, 'The export fails') RETURNING id`;
  const remind = (text: string, created: number, updated: number) =>
    sql`INSERT INTO agent_schedules(agent_id, owner, text, next_at, created_by, created_at, updated_at)
      VALUES (${agent.id}, 'agent', ${text}, now() + interval '1 day', 'agent',
        now() - ${created} * interval '1 hour', now() - ${updated} * interval '1 hour')`;
  await remind('Stood before', 3, 3);
  await remind('Set after', 0, 0);
  await remind('Rewritten after', 3, 0);
  const listed = async (source: Parameters<typeof compare>[1]) => {
    await compare(agent, source);
    const requests = await work(agent.id, (request) =>
      said(request).includes('list_schedules')
        ? { text: 'Done.' }
        : { calls: [['list_schedules', {}]] },
    );
    const seen = requests.map(said).filter((text) => text.includes('Stood before'));
    expect(seen).toHaveLength(2);
    return seen.join();
  };
  const old = await listed({ emailMessageId: message.id });
  expect(old).not.toContain('Set after');
  expect(old).not.toContain('Rewritten after');
  // A case written now may use everything that stands now.
  expect(await listed({ text: 'What comes up?' })).toContain('Set after');
});

test('a read without a recorded result says so, and names the inputs that have one', async () => {
  const recorded: RecordedResult[] = [
    { tool: 'web_read', inputHash: hashContract({ url: 'a' }), input: { url: 'a' }, output: 'A' },
    { tool: 'web.search', inputHash: hashContract({ url: 'b' }), output: 'B' },
    { tool: 'mcp_crm_find', inputHash: hashContract({ id: 1 }), input: { id: 1 }, output: 'C' },
  ];
  reached = 0;
  const tools = evaluationTools(service, recorded);
  const call = async (name: string, input: unknown) => {
    const tool = tools.find((candidate) => candidate.name === name);
    if (tool?.effect !== 'internal') throw new Error(`${name} can still leave Orbit`);
    return (await tool.execute(input, {} as never)).result;
  };
  expect(await call('web_read', { url: 'a' })).toBe('A');
  expect(await call('web_read', { url: 'b' })).toBe('B');
  expect(await call('mcp_crm_find', { id: 1 })).toBe('C');
  expect(await call('web_read', { url: 'c' })).toEqual({
    error: 'Not available in this evaluation.',
    recordedInputs: [{ url: 'a' }],
  });
  expect(reached).toBe(0);
  // A connected tool the agent has is named even when the case recorded nothing for it.
  const [granted] = evaluationTools([], [], ['web.search', 'x.post', 'knowledge.search']);
  expect(granted.name).toBe('web_search');
  expect(evaluationTools([], [], ['web.search', 'x.post', 'knowledge.search'])).toHaveLength(1);
  const [old] = evaluationTools([], [recorded[1]]);
  if (old.effect !== 'internal') throw new Error('A recorded tool can leave Orbit');
  expect(old.name).toBe('web_search');
  expect((await old.execute({ url: 'b' }, {} as never)).result).toBe('B');
  // Knowledge and skills are Orbit's own and answer the same for both versions.
  const local = { ...service[0], name: 'search_knowledge' } as SessionTool;
  expect(evaluationTools([local], [])[0]).toBe(local);
});

test('a failing version fails the comparison and ends the other side', async () => {
  const agent = await seed();
  const { comparisonId } = await compare(agent, { text: 'Hello' });
  const { left_session_id: left, right_session_id: right } = await comparison(comparisonId);
  await sql`UPDATE agent_sessions SET status='failed', ended_at=now(), last_error='The model is unavailable.' WHERE id=${left}`;
  await reconcileEvaluations();
  expect(await comparison(comparisonId)).toMatchObject({
    status: 'failed',
    error: 'The model is unavailable.',
  });
  const [other] = await sql`SELECT status FROM agent_sessions WHERE id=${right}`;
  expect(other.status).toBe('ended');
  // Its queued job finds nothing to do.
  await work(agent.id, () => {
    throw new Error('An ended side called the model.');
  });
});

test('a pause leaves a comparison to continue, a stop ends it', async () => {
  const agent = await seed();
  const { comparisonId } = await compare(agent, { text: 'Hello' });
  await persistLifecycle(actor, agent.id, 'paused');
  await reconcileEvaluations();
  expect((await comparison(comparisonId)).status).toBe('running');
  await persistLifecycle(actor, agent.id, 'stopped');
  expect(await comparison(comparisonId)).toMatchObject({
    status: 'failed',
    error: 'The agent was stopped.',
  });
});

test('a stop and the end of a side do not block each other', async () => {
  for (let round = 0; round < 5; round++) {
    const agent = await seed();
    const { comparisonId } = await compare(agent, { text: 'Hello' });
    const { left_session_id: left, right_session_id: right } = await comparison(comparisonId);
    await work(agent.id, () => ({ text: 'Hi.' }), []);
    await sql`UPDATE evaluation_comparisons SET status='running', finished_at=null WHERE id=${comparisonId}`;
    await sql`UPDATE agent_sessions SET status='sleeping', ended_at=null WHERE id IN (${left}, ${right})`;
    await Promise.all([
      persistLifecycle(actor, agent.id, 'stopped'),
      continueEvaluation(left),
      continueEvaluation(right),
    ]);
    expect((await comparison(comparisonId)).status).not.toBe('running');
  }
});

test('a case comes from this agent only, and an inactive agent starts no comparison', async () => {
  const [owner, other] = [await seed(), await seed()];
  const started = await startTestSession(actor, owner.id, owner.versionIds[0], {
    text: 'Hello',
    from: 'external',
  });
  if ('error' in started) throw new Error(started.error);
  const save = (agentId: string, source: Parameters<typeof saveEvaluationCase>[0]['source']) =>
    saveEvaluationCase({ actor, agentId, title: 'Case', source });
  expect(await save(other.id, { sessionId: started.sessionId })).toHaveProperty('error');
  expect(await save(other.id, { runId: randomUUID() })).toHaveProperty('error');
  expect(await save(other.id, { text: '  ' })).toHaveProperty('error');
  const saved = await save(owner.id, { sessionId: started.sessionId });
  if ('error' in saved) throw new Error(saved.error);
  const begin = (agent: typeof owner, right = agent.versionIds[1]) =>
    startEvaluationComparison({
      actor,
      agentId: agent.id,
      caseId: saved.caseId,
      leftConfigurationId: agent.versionIds[0],
      rightConfigurationId: right,
    });
  expect(await begin(other)).toHaveProperty('error', 'Evaluation case not found.');
  expect(await begin(owner, owner.versionIds[0])).toHaveProperty('error');
  expect(await begin(owner, other.versionIds[0])).toHaveProperty('error');
  await persistLifecycle(actor, owner.id, 'paused');
  expect(await begin(owner)).toHaveProperty('error');
});

test('traces leave out what somebody wrote in private, also when a version is tried on it', async () => {
  const agent = await seed();
  const [thread] =
    await sql`INSERT INTO email_threads(agent_id, provisional) VALUES (${agent.id}, false) RETURNING id`;
  const [message] =
    await sql`INSERT INTO email_messages(agent_id, resend_email_id, event, sender, subject, received_at, thread_id, body)
    VALUES (${agent.id}, ${randomUUID()}, '{}', 'visitor@example.test', 'Hello', now(), ${thread.id}, 'My private question') RETURNING id`;
  const variables = ['LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY', 'LANGFUSE_CAPTURE_CONTENT'];
  const previous = variables.map((name) => process.env[name]);
  installTestTelemetry();
  for (const name of variables) process.env[name] = 'true';
  const traced = async (source: Parameters<typeof compare>[1]) => {
    await compare(agent, source);
    const requests = await work(agent.id, () => ({ text: 'An answer.' }));
    expect(requests).toHaveLength(2);
    return JSON.stringify(getTestSpans().map(({ attributes }) => attributes));
  };
  /** A try that looks something up itself, or lets a delegated task do it. */
  const tried = async (delegates: boolean, look: readonly [string, object]) => {
    await resetTestTelemetry();
    installTestTelemetry();
    for (const name of variables) process.env[name] = 'true';
    const started = await startTestSession(actor, agent.id, agent.versionIds[0], {
      text: 'Is there any mail?',
      from: 'administrator',
    });
    if ('error' in started) throw new Error(started.error);
    const requests = await work(agent.id, (request) => {
      const text = said(request);
      if (text.includes('My private question')) return { text: 'It says: My private question' };
      const child = text.includes('Look in the mailbox');
      if (delegates && !child) return { calls: [['delegate', { task: 'Look in the mailbox' }]] };
      return { calls: [[...look]] };
    });
    expect(requests.some((request) => said(request).includes('My private question'))).toBe(true);
    return JSON.stringify(getTestSpans().map(({ attributes }) => attributes));
  };
  try {
    expect(await traced({ emailMessageId: message.id })).not.toContain('My private question');
    expect(await traced({ text: 'A made-up question' })).toContain('A made-up question');
    await sql`INSERT INTO email_mailboxes(agent_id, address, enabled)
      VALUES (${agent.id}, ${`${agent.id}@example.test`}, true)`;
    await sql`INSERT INTO agent_schedules(agent_id, owner, text, next_at, created_by)
      VALUES (${agent.id}, 'agent', 'Answer: My private question', now() + interval '1 day', 'agent')`;
    const mail = ['read_email_thread', { threadId: thread.id }] as const;
    for (const [delegates, look] of [
      [false, mail],
      [true, mail],
      [false, ['list_schedules', {}]],
    ] as const) {
      const spans = await tried(delegates, look);
      expect(spans).toContain('Is there any mail?');
      expect(spans).not.toContain('My private question');
    }
  } finally {
    await resetTestTelemetry();
    variables.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
  }
});
