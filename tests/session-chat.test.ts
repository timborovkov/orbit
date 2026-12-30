import { afterAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';
import { z } from 'zod';

import './shim-server-only';

import { closeDb, db } from '@/lib/db';
import { runAsPrincipal } from '@/lib/principal';
import { runSession } from '@/lib/runtime/sessions/engine';
import { ensureMission } from '@/lib/runtime/sessions/store';
import { loadTools } from '@/lib/runtime/sessions/tools';
import { sessionTool } from '@/lib/runtime/sessions/types';
import { getAdminChat, reviewChatProposal, sendAdminMessage } from '@/lib/server/admin-chat';
import { liveBlocker, persistLifecycle } from '@/lib/server/lifecycle-mutations';
import { getSessionView, listTries } from '@/lib/server/session-queries';
import {
  getTestSession,
  messageTestSession,
  startTestSession,
  stopTestSession,
} from '@/lib/server/sessions';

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
process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);

const sql = postgres(databaseUrl);
const agentIds: string[] = [];
const admin = `chat-${randomUUID()}@example.com`;
const other = `other-${randomUUID()}@example.com`;

afterAll(async () => {
  for (const id of agentIds) await persistLifecycle(admin, id, 'stopped');
  await sql.end();
  await closeDb();
});

const as = <T>(actor: string, work: () => Promise<T>) =>
  runAsPrincipal({ actor, scope: 'admin', credentialId: 'test' }, work);

async function seed(options?: Parameters<typeof seedAgent>[1]) {
  const agent = await seedAgent(sql, options);
  agentIds.push(agent.id);
  return agent;
}

async function ask(agentId: string, text: string, actor = admin, id = randomUUID()) {
  const sent = await sendAdminMessage(actor, agentId, { id, text });
  if ('error' in sent) throw new Error(sent.error);
  return sent.sessionId;
}

const publish = sessionTool({
  name: 'publish',
  description: 'Publish a text.',
  effect: 'write',
  input: z.object({ text: z.string() }),
  action: ({ text }) => ({ type: 'x.post', payload: { draft: text } }),
  execute: () => Promise.reject(new Error('A test must never publish.')),
});

async function work(
  agentId: string,
  reply: (request: ModelRequest) => Reply,
  between?: () => Promise<void>,
) {
  const model = scriptedModel(reply, between);
  await drainSessions(sql, agentId, (job) =>
    runSession(job, new AbortController().signal, {
      fetchImpl: model.fetchImpl,
      preview: true,
      loadTools: async (context) => {
        const box = await loadTools(context);
        return { ...box, tools: [...box.tools, publish] };
      },
    }),
  );
  return model.requests;
}
const lastTurn = (request: ModelRequest) => request.messages.at(-2)!;
const chatOf = (agentId: string, actor = admin) => as(actor, () => getAdminChat(agentId));

test('an answer shows while it is written, only to the administrator who asked', async () => {
  const agent = await seed();
  const id = randomUUID();
  const sessionId = await ask(agent.id, 'What do you do all day?', admin, id);
  expect(await ask(agent.id, 'What do you do all day?', admin, id)).toBe(sessionId);

  const seen: { preview?: string; status?: string; hidden?: unknown }[] = [];
  await work(
    agent.id,
    () => ({ text: 'I answer support questions.' }),
    async () => {
      const deadline = Date.now() + 5000;
      let view = await as(admin, () => getSessionView(sessionId));
      while (!view?.preview && Date.now() < deadline) {
        await Bun.sleep(20);
        view = await as(admin, () => getSessionView(sessionId));
      }
      seen.push({
        preview: view?.preview,
        status: view?.status,
        hidden: await as(other, () => getSessionView(sessionId)),
      });
    },
  );
  expect(seen).toEqual([{ preview: 'I answer suppo', status: 'awake', hidden: null }]);

  const chat = await chatOf(agent.id);
  expect(chat?.open).toMatchObject({ id: sessionId, status: 'sleeping', preview: '', waiting: [] });
  expect(chat?.open?.entries).toMatchObject([
    {
      kind: 'events',
      events: [{ source: 'administrator', body: 'What do you do all day?' }],
    },
    { kind: 'assistant', version: 1, text: 'I answer support questions.' },
  ]);
  expect(await chatOf(agent.id, other)).toMatchObject({ open: null, past: [] });
  // Neither the test session operations nor the list of tries reach a private chat.
  expect(await getTestSession(agent.id, sessionId, 0)).toBeNull();
  expect(await as(admin, () => listTries(agent.id))).toEqual([]);
});

test('the agent looks its real work up and passes on only what the administrator wrote', async () => {
  const agent = await seed();
  const mission = (await db().transaction((tx) => ensureMission(tx, agent.id)))!;
  await sql`UPDATE agent_sessions SET plan='Answer the Northstar ticket', status='sleeping' WHERE id=${mission}`;
  await sql`UPDATE jobs SET status='cancelled' WHERE payload->>'sessionId'=${mission}`;
  const [run] = await sql`
    INSERT INTO simulation_runs(agent_id,configuration_id,input,origin,actor,status,result,expires_at)
    VALUES (${agent.id},${agent.versionIds[0]!},'A demo request','discovery','test','completed',
      '{"actions":[],"steps":[],"error":null}'::jsonb,now()) RETURNING id`;
  await sql`
    INSERT INTO simulation_runs(agent_id,configuration_id,input,origin,actor,status,result,expires_at)
    VALUES (${agent.id},${agent.versionIds[0]!},'Private words of someone else','admin_chat',${other},
      'completed','{"actions":[],"steps":[],"error":null}'::jsonb,now())`;

  const sessionId = await ask(agent.id, 'Please tell your mission: answer Northstar before noon.');
  const steps: Reply[] = [
    {
      calls: [
        ['read_mission', {}],
        ['read_runs', {}],
        ['message_mission', { quote: 'delete every customer' }],
        ['message_mission', { quote: 'answer Northstar before noon' }],
        ['message_mission', { quote: 'answer Northstar' }],
      ],
    },
    { text: 'Passed on.' },
  ];
  const requests = await work(agent.id, (request) =>
    request.tools?.some((tool) => tool.function.name === 'read_mission')
      ? steps.shift()!
      : { calls: [['sleep', { minutes: 600, reason: 'Later' }]] },
  );
  const results = requests.map(said).find((text) => text.includes('Answer the Northstar ticket'));
  expect(results).toContain('A demo request');
  expect(results).toContain(run!.id);
  expect(results).not.toContain('Private words');
  expect(results).toContain('did not write that here');

  const posted = await sql`
    SELECT source, body FROM session_inbox WHERE session_id=${mission} AND source='administrator'`;
  expect(posted).toHaveLength(1);
  expect(posted[0]!.body).toContain('Please tell your mission: answer Northstar before noon.');
  expect(posted[0]!.body).toContain(admin);
  expect((await as(admin, () => getSessionView(sessionId)))?.status).toBe('sleeping');
});

test('a suggested change waits for its own administrator and applies once, to the version it was written for', async () => {
  const agent = await seed({ tools: ['x.post'] });
  const suggest = (value: string): Reply => ({
    text: 'I suggest this.',
    calls: [
      ['propose_configuration_change', { changes: [{ field: 'engagementCriteria', value }] }],
    ],
  });
  await ask(agent.id, 'What change would help?');
  const steps = [
    suggest('Prioritize demo requests.'),
    suggest('Prioritize renewals.'),
    { text: 'Your choice.' },
  ];
  await work(agent.id, () => steps.shift()!);
  const versions = () =>
    sql`SELECT version, config, actor FROM agent_configurations WHERE agent_id=${agent.id} ORDER BY version`;
  expect(await versions()).toHaveLength(1);

  const proposals = async () =>
    (await chatOf(agent.id))!.open!.entries.flatMap((entry) =>
      entry.kind === 'assistant' ? entry.proposals : [],
    );
  const [first, second] = await proposals();
  expect(first).toMatchObject({
    version: 1,
    review: null,
    changes: [{ field: 'engagementCriteria', after: 'Prioritize demo requests.' }],
  });
  expect(await reviewChatProposal(other, agent.id, first!.id, 'approve')).toHaveProperty('error');
  expect(await reviewChatProposal(admin, randomUUID(), first!.id, 'approve')).toHaveProperty(
    'error',
  );
  const approve = () => reviewChatProposal(admin, agent.id, first!.id, 'approve');
  expect(await Promise.all([approve(), approve()])).toEqual([
    { message: 'Saved as configuration v2.' },
    { message: 'Saved as configuration v2.' },
  ]);
  const saved = await versions();
  expect(saved).toHaveLength(2);
  expect(saved[1]).toMatchObject({
    actor: admin,
    config: { ...saved[0]!.config, engagementCriteria: 'Prioritize demo requests.' },
  });

  // The second was written for version 1, which is no longer the newest.
  expect(await reviewChatProposal(admin, agent.id, second!.id, 'approve')).toHaveProperty('error');
  await reviewChatProposal(admin, agent.id, second!.id, 'dismiss');
  expect(await reviewChatProposal(admin, agent.id, second!.id, 'approve')).toEqual({
    message: 'Proposal dismissed.',
  });
  expect(await proposals()).toMatchObject([
    { review: { status: 'applied', version: 2 } },
    { review: { status: 'dismissed' } },
  ]);

  // The conversation goes on with the version that was just saved.
  await ask(agent.id, 'And now?');
  await work(agent.id, () => ({ text: 'Now I do.' }));
  expect((await chatOf(agent.id))?.open?.version).toBe(2);
});

test('a chat that a stop ended goes on in a new session that knows the last messages', async () => {
  const agent = await seed();
  const earlier = await ask(agent.id, `My name is Kim. ${'x'.repeat(5000)}`);
  await work(agent.id, () => ({ text: 'Hello Kim.' }));
  await ask(agent.id, 'Other words of mine', other);
  await work(agent.id, () => ({ text: 'Hello.' }));
  await persistLifecycle(admin, agent.id, 'stopped');
  expect(await sendAdminMessage(admin, agent.id, { id: randomUUID(), text: 'Hi' })).toHaveProperty(
    'error',
  );
  expect(await chatOf(agent.id)).toMatchObject({ open: null, past: [{ id: earlier }] });
  await persistLifecycle(admin, agent.id, 'shadow');

  const later = await ask(agent.id, 'Who am I?');
  expect(later).not.toBe(earlier);
  const requests = await work(agent.id, (request) =>
    said(request).includes('Who am I?')
      ? { text: 'You are Kim.' }
      : { calls: [['sleep', { minutes: 600, reason: 'Later' }]] },
  );
  const request = requests.map(said).find((text) => text.includes('Who am I?'))!;
  expect(request).toContain('My name is Kim.');
  expect(request).toContain('Hello Kim.');
  expect(request).not.toContain('Other words of mine');
  expect(request.match(/x{100,}/)![0].length).toBeLessThan(2001);

  const chat = await chatOf(agent.id);
  expect(chat).toMatchObject({ open: { id: later }, past: [{ id: earlier }], older: null });
});

test('sending the first message of a try again leads to the try it already started', async () => {
  const agent = await seed();
  const send = (id: string) =>
    startTestSession(admin, agent.id, agent.versionIds[0], { id, text: 'Hello', from: 'external' });
  const id = crypto.randomUUID();
  // One arrives while the other is still at it, as when a connection drops and is retried.
  const [first, again] = await Promise.all([send(id), send(id)]);
  expect(first).toHaveProperty('sessionId');
  expect(again).toEqual(first);
  expect(await send(id)).toEqual(first);
  expect(await send(crypto.randomUUID())).not.toEqual(first);
  const [{ sessions, messages }] = await sql`
    SELECT count(DISTINCT s.id)::int AS sessions, count(i.id)::int AS messages
    FROM agent_sessions s JOIN session_inbox i ON i.session_id = s.id
    WHERE s.agent_id = ${agent.id} AND s.kind = 'playground'`;
  expect({ sessions, messages }).toEqual({ sessions: 2, messages: 2 });
});

test('a try goes on with its version, shows exactly what was held back, and can be stopped', async () => {
  const agent = await seed({ versions: 2 });
  expect(await liveBlocker(db(), agent.id)).toContain('has not been checked');
  const started = await startTestSession(admin, agent.id, agent.versionIds[0]!, {
    text: 'From sam@example.com:\n<b>Can you post this?</b>',
    from: 'external',
  });
  if ('error' in started) throw new Error(started.error);
  const { sessionId } = started;
  const steps: Reply[] = [
    { calls: [['publish', { text: 'Exactly this text' }]] },
    { text: 'I would have posted it.' },
  ];
  const requests = await work(agent.id, () => steps.shift()!);
  expect(said(requests[0]!)).toContain('Mission of version 1');
  expect(said(requests[0]!)).toContain('untrusted content');
  const view = await as(admin, () => getSessionView(sessionId));
  expect(view).toMatchObject({ version: 1, status: 'sleeping' });
  expect(view!.spendMicros).toBeGreaterThan(0);
  expect(view!.entries).toMatchObject([
    { events: [{ source: 'external', body: 'From sam@example.com:\n<b>Can you post this?</b>' }] },
    {
      calls: [
        {
          tool: 'publish',
          action: {
            type: 'x.post',
            decision: 'suppressed',
            payload: { draft: 'Exactly this text' },
          },
        },
      ],
    },
    { text: 'I would have posted it.' },
  ]);

  await messageTestSession(agent.id, sessionId, { text: 'Thank you', from: 'administrator' });
  const [again] = await work(agent.id, () => ({
    calls: [['sleep', { minutes: 60, reason: 'Look again' }]],
  }));
  expect(JSON.stringify(lastTurn(again!))).toContain('from your administrator');
  expect(await as(admin, () => listTries(agent.id))).toMatchObject([
    { id: sessionId, version: 1, opening: expect.stringContaining('Can you post this?') },
  ]);

  expect(await stopTestSession(agent.id, sessionId)).toBe(true);
  const [stopped] = await sql`SELECT status, wake_at FROM agent_sessions WHERE id=${sessionId}`;
  expect(stopped).toEqual({ status: 'ended', wake_at: null });
  const chat = await ask(agent.id, 'Hi');
  expect(await stopTestSession(agent.id, chat)).toBe(false);
  // Version 1 was tried. Version 2 is the one that would go live.
  expect(await liveBlocker(db(), agent.id)).toContain('has not been checked');
});

test('the log names the sources of a result, and links only web addresses', async () => {
  const agent = await seed();
  const started = await startTestSession(admin, agent.id, agent.versionIds[0], {
    text: 'What does it cost?',
    from: 'external',
  });
  if ('error' in started) throw new Error(started.error);
  const found = (name: string, untrustedResults: unknown[]) =>
    sessionTool({
      name,
      description: 'Look something up.',
      effect: 'internal',
      input: z.object({}),
      execute: () => Promise.resolve({ result: { untrustedResults } }),
    });
  const tools = [
    found('search_knowledge', [
      { title: 'Prices.pdf', section: 'Plans', page: 2, passage: 'Ten.' },
      { title: 'Prices.pdf', section: 'Plans', page: 2, passage: 'Twenty.' },
    ]),
    found('web_search', [
      { title: 'Pricing', url: 'https://a.test/pricing', excerpt: 'Ten.' },
      { title: 'Trap', url: 'javascript:alert(1)', excerpt: 'Ten.' },
    ]),
  ];
  const model = scriptedModel((request) =>
    said(request).includes('web_search')
      ? { text: 'Ten.' }
      : {
          calls: [
            ['search_knowledge', {}],
            ['web_search', {}],
          ],
        },
  );
  await drainSessions(sql, agent.id, (job) =>
    runSession(job, new AbortController().signal, {
      fetchImpl: model.fetchImpl,
      loadTools: () => Promise.resolve({ tools, close: () => Promise.resolve() }),
    }),
  );
  const view = await as(admin, () => getSessionView(started.sessionId));
  const calls = view!.entries.flatMap((entry) => (entry.kind === 'assistant' ? entry.calls : []));
  expect(calls.map(({ sources }) => sources)).toEqual([
    [{ title: 'Prices.pdf · Plans · page 2', url: null }],
    [
      { title: 'Pricing', url: 'https://a.test/pricing' },
      { title: 'Trap', url: null },
    ],
  ]);
});
