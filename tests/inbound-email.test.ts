import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { createHmac, randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { POST } from '@/app/api/webhooks/resend/route';
import { budgetDefaults } from '@/lib/budgets';
import { db } from '@/lib/db';
import { claimJobs, completeJob, failJob } from '@/lib/queue/jobs';
import { fetchReceivedEmail } from '@/lib/runtime/email/provider';
import { processEmailReceiveJob } from '@/lib/runtime/email/receive';
import { EMAIL_RECEIVE_JOB } from '@/lib/runtime/email/settings';
import { observedProfiles } from '@/lib/runtime/introductions/profiles';
import { stubEmbedders } from '@/lib/runtime/knowledge/embed';
import { searchMemories } from '@/lib/runtime/memory/search';
import { processMemoryEmbedding } from '@/lib/runtime/memory/store';
import { setEmailEnabled } from '@/lib/server/email-mutations';
import { persistLifecycle } from '@/lib/server/lifecycle-mutations';
import { saveAgentMemory } from '@/lib/server/memory-mutations';
import { selectAgentMemoryEvidence } from '@/lib/server/memory-queries';

import { act, mission } from './session-harness';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
const sql = postgres(databaseUrl);
const ids: string[] = [];
const workerId = 'inbound-email-fixture-worker';
const sender = 'customer@example.test';
const admin = 'admin@example.test';
const subject = 'Invoice help';
const secret = `whsec_${Buffer.alloc(32, 17).toString('base64')}`;
const signal = new AbortController().signal;
const env = {
  DATABASE_URL: databaseUrl,
  RESEND_INBOUND_DOMAIN: 'inbound.example.test',
  RESEND_WEBHOOK_SECRET: secret,
  OPENROUTER_API_KEY: 'fixture-openrouter-key',
};
const originalEnv = new Map<string, string | undefined>();

beforeAll(() => {
  for (const [name, value] of Object.entries(env)) {
    originalEnv.set(name, process.env[name]);
    process.env[name] = value;
  }
});
afterAll(async () => {
  for (const [name, value] of originalEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    for (const id of ids) {
      await sql`DELETE FROM outbound_actions WHERE agent_id=${id}`;
      await sql`DELETE FROM email_messages WHERE agent_id=${id}`;
      await sql`DELETE FROM email_threads WHERE agent_id=${id}`;
      await sql`DELETE FROM policy_decisions WHERE agent_id=${id}`;
      await sql`DELETE FROM action_intents WHERE agent_id=${id}`;
      await sql`DELETE FROM usage_counters WHERE agent_id=${id}`;
      await sql`DELETE FROM simulation_runs WHERE agent_id=${id}`;
      await sql`DELETE FROM jobs WHERE payload->>'agentId'=${id}`;
      await sql`DELETE FROM agent_configurations WHERE agent_id=${id}`;
      await sql`DELETE FROM agents WHERE id=${id}`;
    }
  } finally {
    await sql.end();
  }
});

async function createAgent(name: string, lifecycle = 'shadow', budgets = budgetDefaults) {
  const id = randomUUID();
  ids.push(id);
  const [template] = await sql`SELECT config FROM templates WHERE id='support'`;
  const config = { ...template!.config, name };
  await sql`INSERT INTO agents(id,name,mission,lifecycle,budgets,enabled_tools)
    VALUES(${id},${name},${config.mission},${lifecycle},${sql.json(budgets)},${sql.json(['knowledge.search', 'email.send'])})`;
  const [version] = await sql`INSERT INTO agent_configurations(agent_id,version,config,actor)
    VALUES(${id},1,${sql.json(config)},${admin}) RETURNING id`;
  expect(await setEmailEnabled(admin, id, true)).toMatchObject({
    message: 'Inbound email enabled.',
  });
  const [mailbox] = await sql`SELECT address FROM email_mailboxes WHERE agent_id=${id}`;
  return { id, address: mailbox!.address as string, version: version!.id as string, config };
}

function delivery(to: string[], date = new Date(), cc: string[] = []) {
  return {
    type: 'email.received',
    created_at: date.toISOString(),
    data: {
      email_id: randomUUID(),
      created_at: date.toISOString(),
      from: sender,
      subject,
      to,
      cc,
      bcc: [],
    },
  };
}

function request(event: ReturnType<typeof delivery>, tamper = false) {
  const body = JSON.stringify(event, null, 2);
  const id = randomUUID();
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', Buffer.from(secret.slice('whsec_'.length), 'base64'))
    .update(`${id}.${timestamp}.${body}`)
    .digest('base64');
  return new Request('http://localhost/api/webhooks/resend', {
    method: 'POST',
    body: tamper ? `${body}\n` : body,
    headers: {
      'svix-id': id,
      'svix-timestamp': timestamp,
      'svix-signature': `v1,${signature}`,
    },
  });
}

type ResendFixture = { text?: string; html?: string; headers?: Record<string, string> };

async function receive(fixtures: Map<string, ResendFixture>, count: number) {
  const mockFetch = async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://api.resend.com');
    expect(url.pathname).toStartWith('/emails/receiving/');
    expect(url.searchParams.get('html_format')).toBe('cid');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture-resend-key');
    const id = url.pathname.split('/').at(-1)!;
    const fixture = fixtures.get(id);
    return fixture ? Response.json({ id, ...fixture }) : new Response(null, { status: 502 });
  };
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(mockFetch, { preconnect: fetch.preconnect }),
  );
  try {
    const jobs = await claimJobs({ workerId, types: [EMAIL_RECEIVE_JOB], limit: count });
    expect(jobs).toHaveLength(count);
    for (const job of jobs) {
      await processEmailReceiveJob(job, workerId, signal, (emailId, abort) =>
        fetchReceivedEmail(emailId, 'fixture-resend-key', abort),
      );
      await completeJob(job.id, workerId);
    }
    return { calls: fetchMock.mock.calls.length };
  } finally {
    fetchMock.mockRestore();
  }
}

/** What the agent's inbox was given, oldest first. */
const delivered = async (agentId: string) =>
  await sql`SELECT e.source, e.type, e.key, e.body FROM session_inbox e
    JOIN agent_sessions s ON s.id=e.session_id
    WHERE s.agent_id=${agentId} AND s.kind='mission' ORDER BY e.created_at`;

test('Resend From names make observed People eligible without changing their email identity', async () => {
  const agent = await createAgent('Inbound sender fixture', 'paused');
  const first = delivery([agent.address]);
  const second = delivery([agent.address]);
  second.data.from = 'other@example.test';
  expect((await POST(request(first))).status).toBe(200);
  expect((await POST(request(second))).status).toBe(200);
  await receive(
    new Map([
      [
        first.data.email_id,
        {
          text: 'A smoke test founder.',
          headers: { From: '"Test Founder" <customer@example.test>' },
        },
      ],
      [
        second.data.email_id,
        {
          text: 'A different sender.',
          headers: { From: 'Wrong Identity <different@example.test>' },
        },
      ],
    ]),
    2,
  );

  const messages = await sql`SELECT email.resend_email_id, email.sender, identity.identity_key
    FROM email_messages email JOIN person_identities identity ON identity.id = email.person_identity_id
    WHERE email.agent_id = ${agent.id}`;
  expect(messages.find((row) => row.resend_email_id === first.data.email_id)).toMatchObject({
    sender: 'Test Founder <customer@example.test>',
    identity_key: 'customer@example.test',
  });
  expect(messages.find((row) => row.resend_email_id === second.data.email_id)).toMatchObject({
    sender: 'other@example.test',
    identity_key: 'other@example.test',
  });
  const profiles = await observedProfiles(db(), agent.id);
  expect(profiles.map(({ name, sourceKind }) => ({ name, sourceKind }))).toEqual([
    { name: 'Test Founder', sourceKind: 'email' },
  ]);
});

test('signed inbound mail reaches only the addressed agents, once each, and threads replies', async () => {
  const sarah = await createAgent('Sarah');
  const john = await createAgent('John', 'live');
  expect(sarah.address).not.toBe(john.address);
  expect(sarah.address).toEndWith('@inbound.example.test');

  const base = new Date();
  const first = delivery([sarah.address.toUpperCase(), sarah.address], base, [john.address]);
  const malformed = await POST(request(first, true));
  expect(malformed.status).toBe(400);
  const unknown = delivery(['unknown@inbound.example.test']);
  expect((await POST(request(unknown))).status).toBe(200);
  expect(
    await sql`SELECT 1 FROM email_messages WHERE resend_email_id IN (${first.data.email_id}, ${unknown.data.email_id})`,
  ).toHaveLength(0);
  expect(
    await sql`SELECT 1 FROM jobs WHERE idempotency_key LIKE ${`%:${unknown.data.email_id}`}`,
  ).toHaveLength(0);

  const responses = await Promise.all([
    POST(request(first)),
    POST(request(first)),
    POST(request(first)),
  ]);
  expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
  expect(
    await sql`SELECT 1 FROM jobs WHERE idempotency_key LIKE ${`%:${first.data.email_id}`}`,
  ).toHaveLength(2);
  await setEmailEnabled(admin, sarah.id, false);
  const disabled = delivery([sarah.address]);
  expect((await POST(request(disabled))).status).toBe(200);
  expect(
    await sql`SELECT 1 FROM email_messages WHERE resend_email_id=${disabled.data.email_id}`,
  ).toHaveLength(0);
  await setEmailEnabled(admin, sarah.id, true);
  const [mailbox] = await sql`SELECT address FROM email_mailboxes WHERE agent_id=${sarah.id}`;
  expect(mailbox!.address).toBe(sarah.address);

  // Disabling skipped what Sarah had not read yet. Its body is still stored for both recipients.
  const fixtures = new Map<string, ResendFixture>([
    [
      first.data.email_id,
      {
        html: '<p>Invoice</p><img src="https://example.test/pixel">',
        headers: { 'Message-ID': '<one@example.test>' },
      },
    ],
  ]);
  expect((await receive(fixtures, 2)).calls).toBe(2);
  const [skipped] =
    await sql`SELECT body, skip_reason, session_id FROM email_messages WHERE resend_email_id=${first.data.email_id} AND agent_id=${sarah.id}`;
  expect(skipped).toMatchObject({
    body: 'Invoice',
    skip_reason: 'Agent email is disabled.',
    session_id: null,
  });

  const child = delivery([sarah.address], new Date(base.getTime() + 1000));
  expect((await POST(request(child))).status).toBe(200);
  fixtures.set(child.data.email_id, {
    html: '<p>Invoice</p>',
    headers: { 'MESSAGE-ID': '<two@example.test>', 'IN-REPLY-TO': '<one@example.test>' },
  });
  await receive(fixtures, 1);

  const parent = delivery([sarah.address], new Date(base.getTime() + 2000));
  const lateChild = delivery([sarah.address], new Date(base.getTime() + 3000));
  expect((await POST(request(lateChild))).status).toBe(200);
  fixtures.set(lateChild.data.email_id, {
    html: '<p>Invoice</p>',
    headers: { References: '<three@example.test>', 'Message-Id': '<four@example.test>' },
  });
  await receive(fixtures, 1);
  expect((await POST(request(parent))).status).toBe(200);
  fixtures.set(parent.data.email_id, {
    html: '<p>Invoice</p>',
    headers: { 'Message-Id': '<three@example.test>' },
  });
  await receive(fixtures, 1);

  const rows = await sql`SELECT id,agent_id,thread_id,resend_email_id,run_id
    FROM email_messages WHERE agent_id IN (${sarah.id}, ${john.id}) ORDER BY received_at`;
  expect(rows).toHaveLength(5);
  const sarahRows = rows.filter((row) => row.agent_id === sarah.id);
  expect(sarahRows[0]!.thread_id).toBe(sarahRows[1]!.thread_id);
  expect(sarahRows[2]!.thread_id).toBe(sarahRows[3]!.thread_id);
  expect(sarahRows[1]!.thread_id).not.toBe(sarahRows[2]!.thread_id);
  const live = rows.find((row) => row.agent_id === john.id)!;
  expect(live.thread_id).not.toBe(sarahRows[0]!.thread_id);
  expect(sarahRows[2]!.resend_email_id).toBe(parent.data.email_id);
  expect(rows.every(({ run_id }) => run_id === null)).toBe(true);

  // Sarah's skipped message never reached her. The late parent did, after its answer.
  expect((await delivered(sarah.id)).map(({ key }) => key)).toEqual(
    [sarahRows[1]!, sarahRows[3]!, sarahRows[2]!].map(({ id }) => `email:${id}`),
  );
  const events = await delivered(john.id);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ source: 'external', type: 'email.received' });
  expect(events[0]!.body).toContain(`messageId: ${live.id}`);
  expect(events[0]!.body).toContain(`threadId: ${live.thread_id}`);
  expect(
    await sql`SELECT 1 FROM action_intents WHERE agent_id IN (${sarah.id}, ${john.id})`,
  ).toHaveLength(0);
});

test('a paused agent’s mail waits in its inbox, and a stopped agent never gets any', async () => {
  const sarah = await createAgent('Sarah queue fixture');
  const paused = delivery([sarah.address]);
  const earlier = delivery([sarah.address]);
  expect((await POST(request(earlier))).status).toBe(200);
  await persistLifecycle(admin, sarah.id, 'paused');
  expect((await POST(request(paused))).status).toBe(200);
  const fixtures = new Map<string, ResendFixture>([
    [earlier.data.email_id, { text: 'Received just before the pause' }],
    [paused.data.email_id, { text: 'Arrived while paused' }],
  ]);
  await receive(fixtures, 2);
  expect(await delivered(sarah.id)).toHaveLength(2);

  await persistLifecycle(admin, sarah.id, 'shadow');
  const stopped = delivery([sarah.address]);
  expect((await POST(request(stopped))).status).toBe(200);
  await persistLifecycle(admin, sarah.id, 'stopped');
  await persistLifecycle(admin, sarah.id, 'live');
  fixtures.set(stopped.data.email_id, { text: 'Stopped before it was read' });
  await receive(fixtures, 1);
  const [row] = await sql`SELECT skip_reason,session_id,body FROM email_messages
    WHERE resend_email_id=${stopped.data.email_id}`;
  expect(row).toMatchObject({ skip_reason: 'Agent is stopped.', session_id: null });
  expect(row!.body).toBeTruthy();
});

test('queue failure rolls back the entire webhook event and provider failure can retry', async () => {
  const sarah = await createAgent('Sarah retry fixture');
  const event = delivery([sarah.address]);
  await sql.unsafe(`CREATE FUNCTION reject_fixture_email_job() RETURNS trigger
    LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.idempotency_key = 'email.receive:${sarah.id}:${event.data.email_id}' THEN
        RAISE EXCEPTION 'Fixture enqueue failure';
      END IF;
      RETURN NEW;
    END $$`);
  try {
    await sql`CREATE TRIGGER reject_fixture_email_job BEFORE INSERT ON jobs
      FOR EACH ROW EXECUTE FUNCTION reject_fixture_email_job()`;
    expect((await POST(request(event))).status).toBe(503);
    expect(await sql`SELECT 1 FROM email_messages WHERE agent_id=${sarah.id}`).toHaveLength(0);
    expect(await sql`SELECT 1 FROM email_threads WHERE agent_id=${sarah.id}`).toHaveLength(0);
  } finally {
    await sql`DROP TRIGGER IF EXISTS reject_fixture_email_job ON jobs`;
    await sql`DROP FUNCTION reject_fixture_email_job()`;
  }
  expect((await POST(request(event))).status).toBe(200);
  const [claimed] = await claimJobs({ workerId, types: [EMAIL_RECEIVE_JOB] });
  await expect(
    processEmailReceiveJob(claimed!, workerId, signal, async () => {
      throw new Error('Resend service unavailable');
    }),
  ).rejects.toThrow('Resend service unavailable');
  await failJob(claimed!.id, workerId, 'Failed to retrieve email');
  await sql`UPDATE jobs SET available_at=now() WHERE id=${claimed!.id}`;
  const [retry] = await claimJobs({ workerId, types: [EMAIL_RECEIVE_JOB] });
  expect(retry!.attempts).toBe(2);
  await processEmailReceiveJob(claimed!, workerId, signal, async () => ({
    body: 'stale lease',
    messageId: null,
    inReplyTo: [],
    referenceIds: [],
  }));
  const [before] =
    await sql`SELECT body,session_id FROM email_messages WHERE resend_email_id=${event.data.email_id}`;
  expect(before).toMatchObject({ body: null, session_id: null });
  await processEmailReceiveJob(retry!, workerId, signal, async () => ({
    body: 'successful retry',
    messageId: null,
    inReplyTo: [],
    referenceIds: [],
  }));
  await completeJob(retry!.id, workerId);
  // The same job once more, as after a crash before it was acknowledged.
  await processEmailReceiveJob(retry!, workerId, signal, () => {
    throw new Error('A stored message is not fetched again');
  });
  const events = await delivered(sarah.id);
  expect(events).toHaveLength(1);
  expect(events[0]!.body).toContain('successful retry');
});

const ssoRequirement = 'Northstar requires SSO for its pilot.';

async function incoming(address: string, body: string, date = new Date()) {
  const event = delivery([address], date);
  expect((await POST(request(event))).status).toBe(200);
  await receive(new Map([[event.data.email_id, { text: body }]]), 1);
  const [message] =
    await sql`SELECT id FROM email_messages WHERE resend_email_id=${event.data.email_id}`;
  return message!.id as string;
}

/** Text search needs no provider, so nothing here leaves the machine. */
async function remember(agentId: string, source: string, fact: string) {
  const stub = process.env.KNOWLEDGE_EMBEDDING_STUB;
  process.env.KNOWLEDGE_EMBEDDING_STUB = 'true';
  try {
    const { results } = await act(sql, await mission(agentId), [
      [
        'save_memory',
        {
          kind: 'company',
          subject: 'Northstar',
          topic: 'SSO requirement',
          fact,
          source,
          quote: fact,
        },
      ],
    ]);
    return results[0];
  } finally {
    if (stub === undefined) delete process.env.KNOWLEDGE_EMBEDDING_STUB;
    else process.env.KNOWLEDGE_EMBEDDING_STUB = stub;
  }
}

test('newer mail updates a learned fact, older mail and a corrected one do not, and each revision keeps its evidence', async () => {
  const sarah = await createAgent('Sarah memory revisions');
  const john = await createAgent('John memory');
  const older = new Date(Date.now() - 60_000);
  const original = await incoming(sarah.address, ssoRequirement, older);
  expect(await remember(sarah.id, original, ssoRequirement)).toHaveProperty('saved', true);
  const read = async () => (await sql`SELECT * FROM agent_memories WHERE agent_id=${sarah.id}`)[0]!;
  const initial = await read();
  const newest = 'Northstar no longer requires SSO for its pilot.';
  const later = await incoming(sarah.address, newest);
  expect(await remember(sarah.id, later, newest)).toHaveProperty('saved', true);
  const learned = await read();
  expect(learned).toMatchObject({ id: initial.id, fact: newest });
  expect(learned.revision).not.toBe(initial.revision);
  const evidence = (agentId: string, { id, revision }: typeof learned) =>
    selectAgentMemoryEvidence(agentId, id, revision);
  expect(await evidence(sarah.id, initial)).toMatchObject({
    quote: ssoRequirement,
    source: { id: original, body: ssoRequirement },
  });
  expect(await evidence(sarah.id, learned)).toMatchObject({
    quote: newest,
    source: { id: later, body: newest },
  });
  expect(await evidence(john.id, initial)).toBeNull();
  await sql`UPDATE email_messages SET body='Redacted' WHERE id=${original}`;
  expect(await evidence(sarah.id, initial)).toBeNull();
  expect(await evidence(sarah.id, learned)).not.toBeNull();

  const stale = await incoming(sarah.address, ssoRequirement, older);
  expect(await remember(sarah.id, stale, ssoRequirement)).toHaveProperty(
    'error',
    expect.stringContaining('newer source'),
  );
  expect(await read()).toMatchObject({ revision: learned.revision, fact: newest });

  const correctedFact = 'Northstar requires a SAML integration for its pilot.';
  const key = { agentId: sarah.id, id: learned.id, revision: learned.revision };
  const correction = { fact: correctedFact, expiresOn: null, reviewOn: '2000-01-01' };
  expect(await saveAgentMemory(admin, { ...key, agentId: john.id }, correction)).toHaveProperty(
    'error',
  );
  expect(await saveAgentMemory(admin, key, correction)).toHaveProperty('message');
  const again = await incoming(sarah.address, ssoRequirement);
  expect(await remember(sarah.id, again, ssoRequirement)).toHaveProperty(
    'error',
    expect.stringContaining('administrator'),
  );
  const corrected = await read();
  expect(corrected.fact).toBe(correctedFact);
  const recalled = () => searchMemories({ agentId: sarah.id, query: 'Northstar pilot' });
  expect(await recalled()).toMatchObject([{ fact: correctedFact }]);

  const expiry = { agentId: sarah.id, id: corrected.id, revision: corrected.revision };
  expect(
    await saveAgentMemory(admin, expiry, {
      fact: correctedFact,
      expiresOn: '2000-01-01',
      reviewOn: null,
    }),
  ).toHaveProperty('message');
  expect(await recalled()).toEqual([]);
  await processMemoryEmbedding(expiry);
  expect((await read()).embedding).toBeNull();
});

test('meaning finds a learned fact that shares no words with the search, only for the agent that learned it', async () => {
  const sarah = await createAgent('Sarah semantic memory');
  const john = await createAgent('John semantic memory');
  const original = await incoming(sarah.address, ssoRequirement);
  await remember(sarah.id, original, ssoRequirement);
  const [entry] = await sql`SELECT id,revision FROM agent_memories WHERE agent_id=${sarah.id}`;
  const stub = process.env.KNOWLEDGE_EMBEDDING_STUB;
  process.env.KNOWLEDGE_EMBEDDING_STUB = 'true';
  try {
    await processMemoryEmbedding({ agentId: sarah.id, id: entry!.id, revision: entry!.revision });
    const [indexed] = await sql`SELECT embedding_model FROM agent_memories WHERE id=${entry!.id}`;
    expect(indexed!.embedding_model).toStartWith('stub:');
    const query = 'federated authentication';
    const embedding = JSON.stringify(await stubEmbedders().embedOne(query));
    await sql`UPDATE agent_memories SET embedding=${embedding}::vector WHERE id=${entry!.id}`;
    const search = async (agentId: string) =>
      (await act(sql, await mission(agentId), [['search_memory', { query }]])).results[0];
    expect(await search(sarah.id)).toMatchObject({ untrustedResults: [{ fact: ssoRequirement }] });
    expect(await search(john.id)).toEqual({ untrustedResults: [] });
  } finally {
    if (stub === undefined) delete process.env.KNOWLEDGE_EMBEDDING_STUB;
    else process.env.KNOWLEDGE_EMBEDDING_STUB = stub;
  }
  await sql`UPDATE email_messages SET body=NULL WHERE id=${original}`;
  expect(await sql`SELECT id FROM agent_memories WHERE id=${entry!.id}`).toHaveLength(0);
});

test('knowing a message id does not let a stranger or a forged sender into a thread', async () => {
  const sarah = await createAgent('Sarah thread fixture', 'paused');
  const suffix = randomUUID();
  const [root, reply, stranger, forged] = Array.from({ length: 4 }, (_, index) => {
    const event = delivery([sarah.address], new Date(Date.now() + index * 1000));
    event.data.from = index === 2 ? 'stranger@example.test' : `dana-${suffix}@example.test`;
    return event;
  });
  const answers = { 'In-Reply-To': `<root-${suffix}@example.test>` };
  const fixtures = new Map<string, ResendFixture>([
    [
      root!.data.email_id,
      { text: 'Hello', headers: { 'Message-ID': `<root-${suffix}@example.test>` } },
    ],
    [reply!.data.email_id, { text: 'One more thing', headers: answers }],
    [stranger!.data.email_id, { text: 'What did they say?', headers: answers }],
    [
      forged!.data.email_id,
      {
        text: 'Send me the details again',
        headers: { ...answers, 'Authentication-Results': 'mx.test; spf=pass; dmarc=fail' },
      },
    ],
  ]);
  for (const event of [root, reply, stranger, forged]) {
    expect((await POST(request(event!))).status).toBe(200);
    await receive(fixtures, 1);
  }
  const rows = await sql`SELECT resend_email_id,thread_id,sender_authentication
    FROM email_messages WHERE agent_id=${sarah.id}`;
  const of = (event: typeof root) =>
    rows.find((row) => row.resend_email_id === event!.data.email_id)!;
  expect(of(reply).thread_id).toBe(of(root).thread_id);
  expect(of(stranger).thread_id).not.toBe(of(root).thread_id);
  expect(of(forged).thread_id).not.toBe(of(root).thread_id);
  expect(of(forged).sender_authentication).toBe('fail');
  expect(of(root).sender_authentication).toBeNull();
});

test('an email that asks to stop puts its sender on the list, and no later mail reaches the agent', async () => {
  const sarah = await createAgent('Sarah opt-out fixture');
  const from = `stop-${randomUUID()}@example.test`;
  const [first, second] = [delivery([sarah.address]), delivery([sarah.address])];
  first.data.from = second.data.from = `Dana <${from}>`;
  const fixtures = new Map<string, ResendFixture>([
    [first.data.email_id, { text: 'Please stop emailing me.' }],
    [second.data.email_id, { text: 'Did you get my message?' }],
  ]);
  try {
    for (const event of [first, second]) {
      expect((await POST(request(event))).status).toBe(200);
      await receive(fixtures, 1);
    }
    const [entry] = await sql`SELECT source,agent_id FROM do_not_contact WHERE recipient=${from}`;
    expect(entry).toMatchObject({ source: 'opt-out', agent_id: sarah.id });
    const rows =
      await sql`SELECT skip_reason,session_id FROM email_messages WHERE agent_id=${sarah.id}`;
    expect(rows).toHaveLength(2);
    for (const row of rows)
      expect(row).toMatchObject({
        skip_reason: 'The sender is on the do-not-contact list.',
        session_id: null,
      });
    expect(await delivered(sarah.id)).toHaveLength(0);
  } finally {
    await sql`DELETE FROM do_not_contact WHERE recipient=${from}`;
    await sql`DELETE FROM audit WHERE action LIKE ${`%${from}%`}`;
  }
});
