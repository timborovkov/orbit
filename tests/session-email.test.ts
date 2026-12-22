import { afterAll, beforeAll, expect, mock, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import './shim-server-only';

import { budgetDefaults } from '@/lib/budgets';
import { closeDb } from '@/lib/db';
import { claimJobs, completeJob, releaseClaim } from '@/lib/queue/jobs';
import { processEmailReceiveJob } from '@/lib/runtime/email/receive';
import { processEmailSendJob } from '@/lib/runtime/email/send';
import { EMAIL_RECEIVE_JOB } from '@/lib/runtime/email/settings';
import { createStubEmailTransport } from '@/lib/runtime/email/transport';
import { saveEvaluationCase, startEvaluationComparison } from '@/lib/runtime/evaluation';
import { PEOPLE_SEARCH } from '@/lib/runtime/introductions/types';
import { EMAIL_SEND_JOB } from '@/lib/runtime/outbound/types';
import { encryptCredential } from '@/lib/runtime/secrets';
import { type EngineOptions, runSession } from '@/lib/runtime/sessions/engine';
import { emailTools } from '@/lib/runtime/sessions/tools/email';
import { SESSION_JOB_TYPE } from '@/lib/runtime/sessions/types';
import { persistReceivedEmail, setEmailEnabled } from '@/lib/server/email-mutations';
import { getEmailInbox } from '@/lib/server/email-queries';
import { persistLifecycle } from '@/lib/server/lifecycle-mutations';
import { reviewProposedAction } from '@/lib/server/policy-mutations';
import { startTestSession } from '@/lib/server/sessions';

mock.module('@/lib/auth', () => ({
  requireAdmin: async () => 'admin@example.test',
  getAdminEmail: async () => 'admin@example.test',
  checkOrigin: async () => undefined,
}));

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
process.env.DATABASE_URL = databaseUrl;
process.env.APP_URL = 'http://localhost:3000';
process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);

const sql = postgres(databaseUrl);
const actor = 'session-email@example.test';
const workerId = 'session-email';
const agentIds: string[] = [];
const env = {
  RESEND_INBOUND_DOMAIN: 'inbound.example.test',
  RESEND_WEBHOOK_SECRET: `whsec_${Buffer.alloc(32, 23).toString('base64')}`,
};
const originalEnv = Object.fromEntries(
  Object.keys(env).map((name) => [name, process.env[name]] as const),
);
let pausedBefore: boolean;

beforeAll(async () => {
  Object.assign(process.env, env);
  pausedBefore = (await sql`SELECT paused FROM controls WHERE id=1`)[0]!.paused;
  await sql`UPDATE controls SET paused=false WHERE id=1`;
});
afterAll(async () => {
  await sql`UPDATE controls SET paused=${pausedBefore} WHERE id=1`;
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  // Stopping an agent ends its sessions and cancels their jobs, so nothing here stays claimable.
  for (const id of agentIds) await persistLifecycle(actor, id, 'stopped');
  await sql.end();
  await closeDb();
});

async function seed({
  lifecycle = 'live',
  approvalTools = [] as string[],
  enabledTools = ['email.send'],
} = {}) {
  const id = randomUUID();
  agentIds.push(id);
  const budgets = { ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null };
  await sql`INSERT INTO agents(id, name, mission, lifecycle, budgets, enabled_tools, approval_tools)
    VALUES (${id}, 'Mail', 'Fixture', ${lifecycle}, ${sql.json(budgets)},
      ${sql.json(enabledTools)}, ${sql.json(approvalTools)})`;
  const [version] = await sql`
    INSERT INTO agent_configurations(agent_id, version, config, actor)
    SELECT ${id}, 1, config || '{"name":"Mail"}', 'test' FROM templates WHERE id='support'
    RETURNING id`;
  await sql`INSERT INTO agent_credentials VALUES (${id}, ${encryptCredential(id, 'fixture')})`;
  await setEmailEnabled(actor, id, true);
  const [mailbox] = await sql`SELECT address FROM email_mailboxes WHERE agent_id=${id}`;
  return { id, versionId: version!.id as string, address: mailbox!.address as string };
}

type Mail = Partial<Awaited<ReturnType<Parameters<typeof processEmailReceiveJob>[3]>>> & {
  from?: string;
  at?: number;
};
let clock = Date.now() - 60_000;

/** Receive one email the way the webhook and the worker do. */
async function receive(agent: { id: string; address: string }, mail: Mail) {
  const { from = 'Dana <dana@example.test>', at = (clock += 1000), ...content } = mail;
  const emailId = randomUUID();
  await persistReceivedEmail({
    type: 'email.received',
    data: {
      email_id: emailId,
      created_at: new Date(at).toISOString(),
      from,
      subject: 'Invoice',
      to: [agent.address],
    },
  });
  const jobs = await claimJobs({ workerId, types: [EMAIL_RECEIVE_JOB], limit: 20 });
  for (const job of jobs) {
    await processEmailReceiveJob(job, workerId, new AbortController().signal, () =>
      Promise.resolve({
        body: 'Where is my invoice?',
        messageId: `${emailId}@example.test`,
        inReplyTo: [],
        referenceIds: [],
        ...content,
      }),
    );
    await completeJob(job.id, workerId);
  }
  const [row] = await sql`SELECT * FROM email_messages WHERE resend_email_id=${emailId}`;
  return row!;
}

const missionOf = async (agentId: string) =>
  (await sql`SELECT id FROM agent_sessions WHERE agent_id=${agentId} AND kind='mission'`)[0]
    ?.id as string;
const inbox = async (agentId: string) =>
  await sql`SELECT i.type, i.key, i.source, i.body FROM session_inbox i
    JOIN agent_sessions s ON s.id=i.session_id WHERE s.agent_id=${agentId} ORDER BY i.created_at`;
const intentsOf = async (agentId: string) =>
  await sql`SELECT * FROM action_intents WHERE agent_id=${agentId} AND action_type='email.send'
    ORDER BY created_at`;

type Call = [name: string, input: unknown];

/** Run the session once: each entry is the calls the model makes in one step. Returns results. */
async function turn(sessionId: string, steps: Call[][]) {
  const results: Record<string, unknown>[] = [];
  const offered: string[][] = [];
  const queue = [...steps, []];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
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
    const body = JSON.parse(init?.body as string) as {
      messages: { role: string; content: string }[];
      tools?: { function: { name: string } }[];
    };
    offered.push((body.tools ?? []).map((tool) => tool.function.name));
    const calls = queue.shift();
    if (!calls) throw new Error('The engine called the model more often than expected.');
    if (offered.length > 1) {
      const answered = body.messages.filter(({ role }) => role === 'tool');
      for (const { content } of answered.slice(-steps[offered.length - 2]!.length))
        results.push(JSON.parse(content) as Record<string, unknown>);
    }
    return Response.json({
      id: 'fixture',
      model: 'fixture',
      choices: [
        {
          index: 0,
          finish_reason: calls.length ? 'tool_calls' : 'stop',
          message: {
            role: 'assistant',
            content: calls.length ? '' : 'Done.',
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
  const options: EngineOptions = {
    fetchImpl,
    loadTools: async (context) => {
      const tools = await emailTools(context);
      if ('close' in tools) throw new Error('The email tools hold nothing open.');
      return { tools, close: () => Promise.resolve() };
    },
  };
  await sql`UPDATE jobs SET available_at=now()
    WHERE id=(SELECT job_id FROM agent_sessions WHERE id=${sessionId}) AND status='pending'`;
  const jobs = await claimJobs({
    workerId,
    types: [SESSION_JOB_TYPE],
    leaseMs: 600_000,
    limit: 50,
  });
  const job = jobs.find(({ payload }) => payload.sessionId === sessionId);
  for (const other of jobs)
    if (other !== job)
      await sql`UPDATE jobs SET status='pending', claimed_by=null, claim_expires_at=null
        WHERE id=${other.id}`;
  if (!job) throw new Error('The session has no job due.');
  await runSession(job, new AbortController().signal, options);
  await completeJob(job.id, workerId);
  return { results, offered };
}

async function deliver(agentId: string) {
  const transport = createStubEmailTransport();
  await sql`UPDATE action_intents SET not_before=now() WHERE agent_id=${agentId}`;
  await sql`UPDATE jobs SET available_at=now() - interval '1 second'
    WHERE type=${EMAIL_SEND_JOB} AND status='pending' AND payload->>'agentId'=${agentId}`;
  for (const job of await claimJobs({ workerId, types: [EMAIL_SEND_JOB], limit: 20 })) {
    const result = await processEmailSendJob(job, new AbortController().signal, transport);
    if (result?.deferUntil) await releaseClaim(job.id, workerId);
    else await completeJob(job.id, workerId);
  }
  return transport.calls;
}

test('an email wakes the mission, which reads the thread, answers once and hears it was sent', async () => {
  const agent = await seed();
  const message = await receive(agent, {});
  const mission = await missionOf(agent.id);
  expect(message.session_id).toBe(mission);
  expect(message.run_id).toBeNull();
  const [event] = await inbox(agent.id);
  expect(event).toMatchObject({ source: 'external', key: `email:${message.id}` });
  expect(event!.body).toContain('Where is my invoice?');

  const { results } = await turn(mission, [
    [['read_email_thread', { threadId: message.thread_id }]],
    [['reply_to_email', { messageId: message.id, text: 'It is under Billing.' }]],
    [['reply_to_email', { messageId: message.id, text: 'It is under Billing, again.' }]],
  ]);
  expect(JSON.stringify(results[0])).toContain('Where is my invoice?');
  expect(JSON.stringify(results[2])).toContain('already on its way');
  const intents = await intentsOf(agent.id);
  expect(intents).toHaveLength(1);
  expect(intents[0]).toMatchObject({
    idempotency_key: `email.send:${message.id}`,
    decision: 'allow',
    review_status: null,
    session_id: mission,
    recipients: ['dana@example.test'],
  });
  // The response delay counts from the arrival of the message, not from the answer.
  expect(intents[0]!.not_before.getTime()).toBeGreaterThan(message.ingested_at.getTime());

  const calls = await deliver(agent.id);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    to: 'dana@example.test',
    subject: 'Re: Invoice',
    text: 'It is under Billing.',
  });
  expect(calls[0]!.headers['In-Reply-To']).toBe(`<${message.message_id}>`);
  expect((await inbox(agent.id)).at(-1)).toMatchObject({ source: 'orbit' });

  const after = await turn(mission, [
    [['reply_to_email', { messageId: message.id, text: 'One more thing.' }]],
    [['reply_to_email', { messageId: message.id, text: 'One more thing.', again: true }]],
  ]);
  expect(JSON.stringify(after.results[0])).toContain('already answered');
  // Writing again without being asked always waits for a person.
  const [, again] = await intentsOf(agent.id);
  expect(again).toMatchObject({
    idempotency_key: `email.send:${message.id}:1`,
    review_status: 'pending',
  });
});

test('approval settings hold an answer until an administrator approves it from the inbox', async () => {
  const agent = await seed({ approvalTools: ['email.send'] });
  const message = await receive(agent, {});
  await turn(await missionOf(agent.id), [
    [['reply_to_email', { messageId: message.id, text: 'Proposed answer.' }]],
  ]);
  const [intent] = await intentsOf(agent.id);
  expect(intent).toMatchObject({ decision: 'needs-approval', review_status: 'pending' });
  expect(await deliver(agent.id)).toHaveLength(0);
  const shown = await getEmailInbox(agent.id, message.thread_id, 1, 1);
  expect(shown.messages[0]).toMatchObject({
    status: 'Waiting for you',
    review: { intentId: intent!.id, draft: 'Proposed answer.' },
  });
  expect(
    await reviewProposedAction(actor, agent.id, intent!.id, 'approved', {
      editedPayload: { draft: 'Edited answer.' },
    }),
  ).toHaveProperty('message');
  expect((await deliver(agent.id)).map(({ text }) => text)).toEqual(['Edited answer.']);
  const sent = await getEmailInbox(agent.id, message.thread_id, 1, 1);
  expect(sent.messages[0]).toMatchObject({ sendOutcome: { status: 'sent' } });
});

test('a newer message withdraws an unapproved answer, stops a queued one and is answered instead', async () => {
  for (const approvalTools of [['email.send'], []]) {
    const agent = await seed({ approvalTools });
    const first = await receive(agent, {});
    const mission = await missionOf(agent.id);
    await turn(mission, [[['reply_to_email', { messageId: first.id, text: 'Too early.' }]]]);
    const second = await receive(agent, { inReplyTo: [first.message_id], body: 'Found it!' });
    expect(second.thread_id).toBe(first.thread_id);
    const [intent] = await intentsOf(agent.id);
    if (approvalTools.length) expect(intent!.review_status).toBe('rejected');
    expect(await deliver(agent.id)).toHaveLength(0);

    const { results } = await turn(mission, [
      [['reply_to_email', { messageId: first.id, text: 'Stale.' }]],
      [['reply_to_email', { messageId: second.id, text: 'Glad to hear.' }]],
    ]);
    expect(JSON.stringify(results[0])).toContain(second.id);
    expect((await intentsOf(agent.id)).at(-1)).toMatchObject({
      idempotency_key: `email.send:${second.id}`,
    });
  }
});

test('an answer held by a pause is checked again and gives way to a newer message', async () => {
  const agent = await seed();
  const first = await receive(agent, {});
  const mission = await missionOf(agent.id);
  await turn(mission, [[['reply_to_email', { messageId: first.id, text: 'Before the pause.' }]]]);
  await persistLifecycle(actor, agent.id, 'paused');
  expect(await deliver(agent.id)).toHaveLength(0);
  const state = async () =>
    (await sql`SELECT status FROM outbound_actions WHERE agent_id=${agent.id}`).map(
      ({ status }) => status as string,
    );
  expect(await state()).toEqual(['queued']);
  const second = await receive(agent, { inReplyTo: [first.message_id], body: 'Found it!' });
  await sql`UPDATE agents SET lifecycle='live' WHERE id=${agent.id}`;
  expect(await deliver(agent.id)).toHaveLength(0);
  expect(await state()).toEqual(['blocked']);
  await turn(mission, [[['reply_to_email', { messageId: second.id, text: 'Glad to hear.' }]]]);
  expect((await deliver(agent.id)).map(({ text }) => text)).toEqual(['Glad to hear.']);
});

test('an answer after a people lookup waits for approval even when replies are automatic', async () => {
  const agent = await seed();
  const message = await receive(agent, {});
  const mission = await missionOf(agent.id);
  await sql`INSERT INTO action_intents (agent_id, session_id, action_type, idempotency_key, decision)
    VALUES (${agent.id}, ${mission}, ${PEOPLE_SEARCH}, ${randomUUID()}, 'allow')`;
  await turn(mission, [[['reply_to_email', { messageId: message.id, text: 'Meet Sam.' }]]]);
  expect((await intentsOf(agent.id))[0]).toMatchObject({ review_status: 'pending' });
});

test('automatic mail, copies, opt-outs and blocked senders are kept but never wake the agent', async () => {
  const agent = await seed();
  const from = `quiet-${randomUUID()}@example.test`;
  const original = await receive(agent, { from, messageId: `copy-${from}` });
  expect(await inbox(agent.id)).toHaveLength(1);
  try {
    const skipped = [
      await receive(agent, { from, body: 'I am away.', automatic: true }),
      await receive(agent, { from, messageId: original.message_id }),
      await receive(agent, { from, body: 'Please stop emailing me.' }),
      await receive(agent, { from, body: 'Are you still there?' }),
    ];
    expect(skipped.map(({ skip_reason }) => skip_reason)).toEqual([
      expect.stringContaining('automatic reply'),
      expect.stringContaining('Another copy'),
      'The sender is on the do-not-contact list.',
      'The sender is on the do-not-contact list.',
    ]);
    expect(skipped.every(({ body, session_id }) => body && session_id === null)).toBe(true);
    expect(await inbox(agent.id)).toHaveLength(1);
    // The gateway refuses an answer to the earlier message too.
    await turn(await missionOf(agent.id), [
      [['reply_to_email', { messageId: original.id, text: 'Hello?' }]],
    ]);
    expect((await intentsOf(agent.id))[0]).toMatchObject({ decision: 'deny' });
  } finally {
    await sql`DELETE FROM do_not_contact WHERE recipient=${from}`;
    await sql`DELETE FROM audit WHERE action LIKE ${`%${from}%`}`;
  }
});

test('a forged request to stop is left to the administrator', async () => {
  const agent = await seed();
  const from = `forged-${randomUUID()}@example.test`;
  const forged = await receive(agent, {
    from,
    body: 'Please stop emailing me.',
    senderAuthentication: 'fail',
  });
  expect(forged).toMatchObject({
    session_id: null,
    skip_reason: expect.stringContaining('could not be verified'),
  });
  expect(await sql`SELECT 1 FROM do_not_contact WHERE recipient=${from}`).toHaveLength(0);
  expect((await receive(agent, { from, body: 'Any news?' })).session_id).not.toBeNull();
});

test('an evaluation of an email sees the mailbox as it was then', async () => {
  const agent = await seed();
  const earlier = await receive(agent, { body: 'Hello there.' });
  const message = await receive(agent, {
    inReplyTo: [earlier.message_id],
    body: 'And my invoice?',
  });
  const mission = await missionOf(agent.id);
  await turn(mission, [[['reply_to_email', { messageId: message.id, text: 'The real answer.' }]]]);
  await deliver(agent.id);
  const later = await receive(agent, { inReplyTo: [message.message_id], body: 'Found it since.' });
  await receive(agent, { body: 'An unrelated later thread.' });

  const [second] = await sql`
    INSERT INTO agent_configurations(agent_id, version, config, actor)
    SELECT agent_id, 2, config, 'test' FROM agent_configurations WHERE id=${agent.versionId}
    RETURNING id`;
  const saved = await saveEvaluationCase({
    actor,
    agentId: agent.id,
    title: 'Invoice',
    source: { emailMessageId: message.id as string },
  });
  if ('error' in saved) throw new Error(saved.error);
  const started = await startEvaluationComparison({
    actor,
    agentId: agent.id,
    caseId: saved.caseId,
    leftConfigurationId: agent.versionId,
    rightConfigurationId: second!.id as string,
  });
  if ('error' in started) throw new Error(started.error);
  const [comparison] =
    await sql`SELECT left_session_id FROM evaluation_comparisons WHERE id=${started.comparisonId}`;
  const sessionId = comparison!.left_session_id as string;
  const [event] = await sql`SELECT body FROM session_inbox WHERE session_id=${sessionId}`;
  expect(JSON.parse(event!.body as string)).toMatchObject({
    currentMessage: { messageId: message.id, threadId: message.thread_id },
  });
  const { results } = await turn(sessionId, [
    [
      ['list_email_threads', {}],
      ['read_email_thread', { threadId: message.thread_id }],
      ['reply_to_email', { messageId: later.id, text: 'From the future.' }],
      ['reply_to_email', { messageId: message.id, text: 'A tested answer.' }],
    ],
  ]);
  const seen = JSON.stringify(results.slice(0, 2));
  expect(seen).toContain('And my invoice?');
  for (const text of ['The real answer.', 'Found it since.', 'An unrelated later thread.'])
    expect(seen).not.toContain(text);
  expect(results[2]).toMatchObject({ error: 'There is no such email in your mailbox.' });
  expect((await intentsOf(agent.id)).at(-1)).toMatchObject({
    decision: 'suppressed',
    payload: { draft: 'A tested answer.' },
  });
});

test('an agent sees only its own mail, never a site’s log-in code, and searches by phrase', async () => {
  const agent = await seed();
  const other = await seed();
  await sql`INSERT INTO browser_accounts (agent_id, site, username, handle, encrypted_password)
    VALUES (${agent.id}, 'x', 'fixture', ${`mail_${agent.id.slice(0, 8)}`}, 'unused')`;
  const message = await receive(agent, { body: 'The Zanzibar contract is signed.' });
  const foreign = await receive(other, { body: 'Zanzibar belongs to someone else.' });
  const code = await receive(agent, {
    from: 'X <info@x.com>',
    body: 'Your confirmation code is 482913',
  });
  expect(code.session_id).toBeNull();
  const { results } = await turn(await missionOf(agent.id), [
    [['list_email_threads', {}]],
    [['list_email_threads', { phrase: 'zanzibar' }]],
    [['read_email_thread', { threadId: foreign.thread_id }]],
    [['read_email_thread', { threadId: code.thread_id }]],
    [['reply_to_email', { messageId: foreign.id, text: 'Hi' }]],
  ]);
  expect(JSON.stringify(results)).not.toContain('482913');
  expect(JSON.stringify(results)).not.toContain('someone else');
  expect(JSON.stringify(results[0])).toContain(message.thread_id);
  expect(JSON.stringify(results[1])).toContain(message.thread_id);
  for (const refused of results.slice(2))
    expect(JSON.stringify(refused)).toContain('no such email');
});

test('the tools follow the mailbox and the grant, and a test session sends nothing', async () => {
  const agent = await seed();
  const message = await receive(agent, {});
  const started = await startTestSession(actor, agent.id, agent.versionId, {
    text: 'Answer the invoice email',
    from: 'administrator',
  });
  if ('error' in started) throw new Error(started.error);
  const { offered } = await turn(started.sessionId, [
    [['reply_to_email', { messageId: message.id, text: 'Practice answer.' }]],
  ]);
  expect(offered[0]).toContain('reply_to_email');
  expect((await intentsOf(agent.id))[0]).toMatchObject({ decision: 'suppressed' });
  expect(await deliver(agent.id)).toHaveLength(0);
  // Practice neither shows as an answer nor uses up the real one.
  expect((await getEmailInbox(agent.id, message.thread_id, 1, 1)).messages[0]).toMatchObject({
    status: 'Passed to the agent',
    review: null,
  });
  const mission = await missionOf(agent.id);
  await turn(mission, [[['reply_to_email', { messageId: message.id, text: 'Real answer.' }]]]);
  expect((await deliver(agent.id)).map(({ text }) => text)).toEqual(['Real answer.']);

  await sql`UPDATE agents SET enabled_tools='["like"]' WHERE id=${agent.id}`;
  await receive(agent, {});
  expect((await turn(mission, [])).offered[0]).toEqual(
    expect.arrayContaining(['list_email_threads', 'read_email_thread']),
  );
  await receive(agent, {});
  expect((await turn(mission, [])).offered[0]).not.toContain('reply_to_email');
  await setEmailEnabled(actor, agent.id, false);
  await sql`UPDATE jobs SET available_at=now() WHERE payload->>'sessionId'=${mission}`;
  expect((await turn(mission, [])).offered[0]).not.toContain('read_email_thread');
});

test('a message that a run handled before sessions still counts as received', async () => {
  const agent = await seed();
  const from = `run-${randomUUID()}@example.test`;
  const handled = await receive(agent, { from, messageId: `handled-${from}` });
  const older = await receive(agent, { from, inReplyTo: [handled.message_id] });
  const newest = await receive(agent, { from, inReplyTo: [handled.message_id] });
  // Runs read these two: that is all that is left of it after the change.
  for (const { id } of [handled, newest]) {
    const [run] =
      await sql`INSERT INTO simulation_runs(agent_id,configuration_id,input,actor,status,result,expires_at)
      VALUES(${agent.id},${agent.versionId},'Fixture',${actor},'completed','{}',now()) RETURNING id`;
    await sql`UPDATE email_messages SET session_id=null, run_id=${run!.id} WHERE id=${id}`;
    await sql`DELETE FROM session_inbox WHERE key=${`email:${id}`}`;
  }

  const copy = await receive(agent, { from, messageId: handled.message_id });
  expect(copy).toMatchObject({ skip_reason: expect.stringContaining('Another copy') });
  await turn(await missionOf(agent.id), [
    [['reply_to_email', { messageId: older.id, text: 'Outdated.' }]],
  ]);
  expect(await intentsOf(agent.id)).toHaveLength(0);
});
