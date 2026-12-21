import { afterAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { budgetDefaults } from '@/lib/budgets';
import { db } from '@/lib/db';
import { doNotContactFailure } from '@/lib/policy/do-not-contact';
import type { PolicyContext } from '@/lib/policy/gateway';
import { claimJobs } from '@/lib/queue/jobs';
import { browserLoginEmailSkip } from '@/lib/runtime/browser/codes';
import { bindBrowserSubmit, dispatchBrowserSubmit } from '@/lib/runtime/browser/submit';
import { processSimulationRunForOrigin } from '@/lib/runtime/execute';
import type { ModelCall } from '@/lib/runtime/simulation';
import { persistBrowserTaskGrant } from '@/lib/server/policy-mutations';

// Real PostgreSQL for the checks that live in SQL: who an action may touch, which conversations
// another agent is in, and how many actions go out per hour.
const databaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgres://orbit:orbit_dev@127.0.0.1:5432/orbit_test';
if (!new URL(databaseUrl).pathname.endsWith('/orbit_test')) throw new Error('Use orbit_test.');
process.env.DATABASE_URL = databaseUrl;
process.env.ORBIT_ENCRYPTION_KEY ??= 'a'.repeat(64);
const sql = postgres(databaseUrl);
const actor = 'browser-submit-fixture@example.test';
const agents: string[] = [];
const events: string[] = [];
const workerId = `browser-submit-${randomUUID()}`;

afterAll(async () => {
  for (const id of agents) {
    await sql`delete from outbound_actions where agent_id = ${id}`;
    await sql`delete from policy_decisions where agent_id = ${id}`;
    await sql`delete from action_intents where agent_id = ${id}`;
    await sql`delete from x_reply_credentials where agent_id = ${id}`;
    await sql`delete from source_events where agent_id = ${id}`;
    await sql`delete from usage_counters where agent_id = ${id}`;
    await sql`delete from simulation_runs where agent_id = ${id}`;
    await sql`delete from agent_configurations where agent_id = ${id}`;
    await sql`delete from browser_leases where agent_id = ${id}`;
    await sql`delete from browser_accounts where agent_id = ${id}`;
    await sql`delete from jobs where payload->>'agentId' = ${id}`;
    await sql`delete from agents where id = ${id}`;
  }
  await sql`delete from audit where actor = ${actor}`;
  await sql.end();
});

async function agent(handle?: string, disclosed = true) {
  const id = randomUUID();
  agents.push(id);
  await sql`insert into agents (id, name, mission, lifecycle)
    values (${id}, ${'Browser submit fixture ' + id}, 'Test browser actions.', 'live')`;
  if (handle)
    await sql`insert into browser_accounts
      (agent_id, site, username, handle, encrypted_password, automation_disclosed)
      values (${id}, 'x', ${handle + '@example.test'}, ${handle}, 'unused', ${disclosed})`;
  return id;
}

/** Each fixture uses its own post ids so tests never see each other's rows. */
const postId = () => String(Math.floor(Math.random() * 1e15) + 1e15);

const policy = (agentId: string) => ({ agentId, runId: randomUUID() }) as PolicyContext;

function bind(agentId: string, input: Parameters<typeof bindBrowserSubmit>[2]) {
  return db().transaction((tx) => bindBrowserSubmit(tx, policy(agentId), input));
}

async function seenPost(agentId: string, id: string, conversation: string, author = 'someone') {
  events.push(id);
  await sql`insert into source_events
    (agent_id, provider, provider_event_id, thread_id, author_username, payload, text)
    values (${agentId}, 'x', ${id}, ${conversation}, ${author}, '{}', 'post')`;
}

async function intent(
  agentId: string,
  type: string,
  key: string,
  payload: Record<string, unknown> = {},
) {
  const [row] = await sql<{ id: string }[]>`insert into action_intents
    (agent_id, action_type, payload, idempotency_key, decision)
    values (${agentId}, ${type}, ${sql.json(payload)}, ${key}, 'allow') returning id`;
  return row.id;
}

test('an account must exist and be labelled as automated', async () => {
  const none = await agent();
  expect(await bind(none, { site: 'x', kind: 'post', text: 'Hello' })).toEqual({
    error: 'This agent has no X account in Orbit.',
  });
  const hidden = await agent(`hidden_${postId()}`, false);
  expect(await bind(hidden, { site: 'x', kind: 'post', text: 'Hello' })).toMatchObject({
    error: expect.stringContaining('labelled as automated'),
  });
});

test('an agent never acts on its own posts or another Orbit agent’s, by browser or API', async () => {
  const handle = `self_${postId().slice(0, 8)}`;
  const self = await agent(handle);
  expect(
    await bind(self, {
      site: 'x',
      kind: 'like',
      target: `https://x.com/${handle.toUpperCase()}/status/${postId()}`,
    }),
  ).toEqual({ error: 'Choose another account’s content, not this agent’s own.' });

  const otherHandle = `peer_${postId().slice(0, 8)}`;
  await agent(otherHandle);
  expect(await bind(self, { site: 'x', kind: 'follow', target: `@${otherHandle}` })).toMatchObject({
    error: `@${otherHandle} is operated by another Orbit agent. Orbit agents do not interact with each other.`,
  });

  const apiAgent = await agent();
  const apiHandle = `api_${postId().slice(0, 8)}`;
  await sql`insert into x_reply_credentials (agent_id, user_id, username, encrypted_token)
    values (${apiAgent}, ${postId()}, ${apiHandle}, 'unused')`;
  expect(
    await bind(self, {
      site: 'x',
      kind: 'reply',
      target: `https://x.com/${apiHandle}/status/${postId()}`,
      text: 'Hi',
    }),
  ).toMatchObject({ error: expect.stringContaining('another Orbit agent') });
});

test('a reply anywhere in a conversation another agent is in is refused', async () => {
  const self = await agent(`conv_${postId().slice(0, 8)}`);
  const other = await agent(`convb_${postId().slice(0, 8)}`);
  const root = postId();
  const laterReply = postId();
  await seenPost(self, root, root);
  await seenPost(self, laterReply, root);
  // The other agent answered the root post through the X API.
  await intent(other, 'x.reply', `x.reply:${other}:unbound:${root}`);
  expect(
    await bind(self, {
      site: 'x',
      kind: 'reply',
      target: `https://x.com/dave/status/${laterReply}`,
      text: 'Joining in',
    }),
  ).toEqual({ error: 'Another Orbit agent already took part in this conversation.' });

  // A different conversation is fine, and the stored thread is the conversation id.
  const elsewhere = postId();
  const allowed = await bind(self, {
    site: 'x',
    kind: 'reply',
    target: `https://x.com/dave/status/${elsewhere}`,
    text: 'Hello',
  });
  expect(allowed).toMatchObject({ candidate: { payload: { threadId: elsewhere } } });
});

test('another agent’s browser action in the conversation also counts', async () => {
  const self = await agent(`bconv_${postId().slice(0, 8)}`);
  const other = await agent(`bconvb_${postId().slice(0, 8)}`);
  const root = postId();
  const reply = postId();
  await seenPost(self, reply, root);
  await intent(other, 'browser.submit', `browser.submit:x:like:${other}:${root}`, {
    site: 'x',
    kind: 'like',
    targetId: root,
    threadId: root,
  });
  expect(
    await bind(self, { site: 'x', kind: 'like', target: `https://x.com/erin/status/${reply}` }),
  ).toEqual({ error: 'Another Orbit agent already took part in this conversation.' });
});

test('proposals stop at the hourly limit', async () => {
  const self = await agent(`limit_${postId().slice(0, 8)}`);
  for (let index = 0; index < 2; index++)
    await intent(self, 'browser.submit', `browser.submit:x:post:${self}:home:${randomUUID()}`, {
      site: 'x',
      kind: 'post',
    });
  expect(await bind(self, { site: 'x', kind: 'post', text: 'Third' })).toEqual({
    error: 'This agent reached 2 X post actions this hour.',
  });
});

/** An approved action whose delivery job this worker has claimed. */
async function approved(agentId: string, payload: Record<string, string>) {
  const key = `browser.submit:${payload.site}:${payload.kind}:${agentId}:${randomUUID()}`;
  const intentId = await intent(agentId, 'browser.submit', key, payload);
  const [job] = await sql<{ id: string }[]>`insert into jobs (type, payload)
    values ('browser.submit', ${sql.json({ agentId })}) returning id`;
  const [outbound] = await sql<{ id: string }[]>`insert into outbound_actions
    (agent_id, intent_id, action_type, status, idempotency_key, body, job_id)
    values (${agentId}, ${intentId}, 'browser.submit', 'queued', ${key}, 'Hi', ${job.id}) returning id`;
  await sql`update jobs set payload = payload || ${sql.json({ outboundId: outbound.id })}
    where id = ${job.id}`;
  const claimed = (await claimJobs({ workerId, types: ['browser.submit'], limit: 20 })).find(
    ({ id }) => id === job.id,
  );
  if (!claimed) throw new Error('The delivery job was not claimed.');
  return { claimed, outboundId: outbound.id };
}

const deliver = (claimed: Parameters<typeof dispatchBrowserSubmit>[0]) =>
  dispatchBrowserSubmit(claimed, new AbortController().signal);

const delivered = async (outboundId: string) =>
  (await sql`select status, reason from outbound_actions where id = ${outboundId}`)[0];

test('approved actions wait at delivery once the hourly limit has gone out', async () => {
  const self = await agent(`deliver_${postId().slice(0, 8)}`);
  const payload = { site: 'x', kind: 'post', url: 'https://x.com/compose/post', draft: 'Hi' };
  // Two posts already went out in the last hour.
  for (let index = 0; index < 2; index++) {
    const key = `browser.submit:x:post:${self}:home:${randomUUID()}`;
    const id = await intent(self, 'browser.submit', key, payload);
    await sql`insert into outbound_actions
      (agent_id, intent_id, action_type, status, idempotency_key, body, dispatched_at)
      values (${self}, ${id}, 'browser.submit', 'sent', ${key}, 'Hi', now() - interval '10 minutes')`;
  }
  // A third, approved together with them, is delivered now.
  const { claimed, outboundId } = await approved(self, payload);
  const before = Date.now();
  const result = await deliver(claimed);
  expect(result).toMatchObject({ deferUntil: expect.any(Date) });
  const wait = (result as { deferUntil: Date }).deferUntil.getTime() - before;
  expect(wait).toBeGreaterThan(14 * 60_000);
  expect(wait).toBeLessThan(16 * 60_000);
  expect(await delivered(outboundId)).toEqual({
    status: 'queued',
    reason: 'Waiting: this agent sent 2 X post actions in the last hour.',
  });
  // No browser session was opened for it.
  expect(await sql`select 1 from browser_leases where agent_id = ${self}`).toHaveLength(0);
});

test('delivery repeats the account and conversation checks made at proposal', async () => {
  const self = await agent(`late_${postId().slice(0, 8)}`);
  const peer = await agent(`lateb_${postId().slice(0, 8)}`);
  const [root, target] = [postId(), postId()];
  await seenPost(self, target, root);
  const payload = {
    site: 'x',
    kind: 'like',
    url: `https://x.com/erin/status/${target}`,
    targetId: target,
    threadId: root,
  };
  const reply = { site: 'x', kind: 'like', targetId: root, threadId: root };
  const key = `browser.submit:x:like:${peer}:${root}`;
  const peerIntent = await intent(peer, 'browser.submit', key, reply);

  // The peer's own proposal still waits, so it holds nothing up: delivery goes on to the browser,
  // which this fixture has no configuration for.
  const waiting = await approved(self, payload);
  await expect(deliver(waiting.claimed)).rejects.toThrow('no saved configuration');
  await sql`delete from jobs where id = ${waiting.claimed.id}`;

  await sql`insert into outbound_actions
    (agent_id, intent_id, action_type, status, idempotency_key, body, dispatched_at)
    values (${peer}, ${peerIntent}, 'browser.submit', 'sent', ${key}, '', now())`;
  const joined = await approved(self, payload);
  await deliver(joined.claimed);
  expect(await delivered(joined.outboundId)).toEqual({
    status: 'blocked',
    reason: 'Another Orbit agent already took part in this conversation.',
  });

  await sql`update browser_accounts set automation_disclosed = false where agent_id = ${self}`;
  const unlabelled = await approved(self, { ...payload, targetId: postId() });
  await deliver(unlabelled.claimed);
  expect(await delivered(unlabelled.outboundId)).toMatchObject({
    status: 'blocked',
    reason: expect.stringContaining('labelled as automated'),
  });
  expect(await sql`select 1 from browser_leases where agent_id = ${self}`).toHaveLength(0);
});

test('no action reaches someone on the do-not-contact list, whatever form names them', async () => {
  const self = await agent();
  const [post, unseen, authorId] = [postId(), postId(), postId()];
  const handle = `dnc_${postId().slice(0, 8)}`;
  await seenPost(self, post, post, handle.toUpperCase());
  await sql`update source_events set author_id = ${authorId} where provider_event_id = ${post}`;
  const check = (type: string, recipients: string[], payload?: Record<string, unknown>) =>
    db().transaction((tx) => doNotContactFailure(tx, self, { type, recipients, payload }));
  // The handle in the URL is the model's; the post's author is who it reaches.
  const like = { site: 'x', kind: 'like', targetId: post, handle: 'someone_else' };
  const listed = 'This person is on the do-not-contact list. No agent may contact them.';
  expect(await check('browser.submit', [], like)).toBeNull();

  // A refused API reply also stops the browser path.
  await sql`insert into recipient_consents (agent_id, recipient, scope, evidence, granted, actor)
    values (${self}, ${`x:${authorId}`}, 'x.reply', 'Declined', false, ${actor})`;
  expect(await check('browser.submit', [], like)).toContain('declined or revoked consent');
  await sql`delete from recipient_consents where agent_id = ${self}`;

  await sql`insert into do_not_contact (recipient, source, evidence, actor)
    values (${`x:@${handle}`}, 'admin', '', ${actor})`;
  try {
    expect(await check('browser.submit', [], like)).toBe(listed);
    expect(await check('x.reply', [`x:${authorId}`])).toBe(listed);
    expect(await check('x_dm.reply', [`x:${authorId}`])).toBe(listed);
    expect(await check('x.post', [], { draft: `Thanks @${handle}!` })).toBe(listed);
    expect(await check('x.reply', [`x:${postId()}`])).toBeNull();
    expect(await check('browser.submit', [], { ...like, targetId: unseen })).toContain(
      'has not seen who wrote this post',
    );
  } finally {
    await sql`delete from do_not_contact where actor = ${actor}`;
  }
});

test('browsing is granted and withdrawn per agent', async () => {
  const self = await agent();
  expect(await persistBrowserTaskGrant(actor, self, true)).toEqual({
    message: 'Browsing permission saved.',
  });
  expect((await sql`select enabled_tools from agents where id = ${self}`)[0].enabled_tools).toEqual(
    ['browser.task'],
  );
  await persistBrowserTaskGrant(actor, self, false);
  expect((await sql`select enabled_tools from agents where id = ${self}`)[0].enabled_tools).toEqual(
    [],
  );
  const audited = await sql`select action from audit where actor = ${actor}
    and action like ${'%' + self} order by created_at`;
  expect(audited.map(({ action }) => action)).toEqual([
    `Enabled browser.task for Browser submit fixture ${self}`,
    `Disabled browser.task for Browser submit fixture ${self}`,
  ]);
});

test('log-in mail from the agent’s own sites is not treated as a conversation', async () => {
  const self = await agent(`mail_${postId().slice(0, 8)}`);
  const none = await agent();
  const skip = (agentId: string, sender: string, subject = 'Hello', body = 'How are you?') =>
    db().transaction((tx) => browserLoginEmailSkip(tx, agentId, { sender, subject, body }));
  expect(await skip(self, 'X <verify@x.com>')).toContain('X');
  expect(await skip(self, 'info@mail.x.com')).toContain('X');
  expect(await skip(self, 'friend@example.com')).toBeNull();
  expect(await skip(self, 'noreply@x.com.evil.example')).toBeNull();
  expect(await skip(none, 'verify@x.com')).toBeNull();

  // An added site's domain is also where people write from: only its log-in codes are skipped.
  const domain = `forum.acme-${postId().slice(0, 8)}.example`;
  await sql`insert into browser_sites (agent_id, domain, home_url) values (${self}, ${domain}, ${`https://${domain}/`})`;
  await sql`insert into browser_accounts (agent_id, site, username, handle, encrypted_password)
    values (${self}, ${domain}, 'mail_forum', 'mail_forum', 'unused')`;
  const company = domain.replace(/^forum\./, '');
  expect(await skip(self, `jane@${company}`)).toBeNull();
  expect(await skip(self, `jane@${company}`, 'Invoice 482913')).toBeNull();
  // The company's own mail can name an order to confirm; it is still a conversation.
  expect(
    await skip(self, `jane@${company}`, 'Order PO12345', 'Can you confirm order PO12345?'),
  ).toBeNull();
  expect(await skip(self, `noreply@${domain}`, 'Your verification code', 'Code: 482913')).toContain(
    domain,
  );
  // The forum's codes may come from the company's own domain.
  expect(await skip(self, `noreply@${company}`, 'Log-in code 7Q4K9Z', '')).toContain(domain);
});

async function site(
  agentId: string,
  domain: string,
  writeMode: 'read' | 'ask' | 'full',
  perHour = 10,
) {
  await sql`insert into browser_sites (agent_id, domain, home_url, write_mode, writes_per_hour)
    values (${agentId}, ${domain}, ${`https://${domain}/`}, ${writeMode}, ${perHour})`;
}

const action = (domain: string, path = '/') => ({
  site: domain,
  kind: 'action' as const,
  target: `https://${domain}${path}`,
  summary: 'Upvote the welcome thread.',
});

test('an added site takes approved actions only in Ask first, and each one waits for review', async () => {
  const self = await agent();
  const domain = `forum-${postId().slice(0, 8)}.example.com`;
  expect(await bind(self, action(domain))).toEqual({
    error: `${domain} is not one of this agent’s sites.`,
  });
  await site(self, domain, 'read');
  expect(await bind(self, action(domain))).toEqual({
    error: `${domain} is read-only for this agent.`,
  });
  await sql`update browser_sites set write_mode = 'full' where agent_id = ${self}`;
  expect(await bind(self, action(domain))).toMatchObject({
    error: expect.stringContaining('use browser_task there'),
  });
  await sql`update browser_sites set write_mode = 'ask' where agent_id = ${self}`;
  const bound = await bind(self, action(domain, '/t/1#reply'));
  if (!('candidate' in bound)) throw new Error(bound.error);
  expect(bound.candidate.requiresReview).toBe(true);
  expect(bound.candidate.payload).toMatchObject({
    site: domain,
    kind: 'action',
    url: `https://${domain}/t/1`,
    summary: 'Upvote the welcome thread.',
    reason: `Upvote the welcome thread. · https://${domain}/t/1`,
  });
  // A target off the site is refused before anything is stored.
  expect(
    await bind(self, { ...action(domain), target: 'https://elsewhere.example.org/' }),
  ).toMatchObject({ error: expect.stringContaining(`https page on ${domain}`) });
});

test('an added site’s actions need a labelled account, avoid other agents and keep the limit', async () => {
  const self = await agent();
  const other = await agent();
  const domain = `club-${postId().slice(0, 8)}.example.com`;
  await site(self, domain, 'ask', 2);
  await sql`insert into browser_accounts
    (agent_id, site, username, handle, encrypted_password, automation_disclosed)
    values (${self}, ${domain}, 'self', 'self_agent', 'unused', false)`;
  expect(await bind(self, action(domain))).toMatchObject({
    error: expect.stringContaining('labelled as automated'),
  });
  await sql`update browser_accounts set automation_disclosed = true where agent_id = ${self}`;
  await sql`insert into browser_accounts (agent_id, site, username, handle, encrypted_password)
    values (${other}, ${domain}, 'other', 'other_agent', 'unused')`;
  expect(await bind(self, action(domain, '/u/@Other_Agent'))).toMatchObject({
    error: expect.stringContaining('operated by another Orbit agent'),
  });
  for (let index = 0; index < 2; index++)
    await intent(self, 'browser.submit', `browser.submit:${domain}:${randomUUID()}`, {
      site: domain,
      kind: 'action',
    });
  expect(await bind(self, action(domain))).toEqual({
    error: `This agent reached 2 ${domain} approved actions this hour.`,
  });
});

test('an agent whose only lookup is its browser gets the browser task and room to follow up', async () => {
  const self = await agent();
  await sql`update agents set enabled_tools = '["browser.task"]',
    budgets = ${sql.json({ ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null })}
    where id = ${self}`;
  await sql`insert into agent_configurations (agent_id, version, config, actor)
    select ${self}, 1, config, ${actor} from templates where id = 'sales'`;
  const [run] = await sql`insert into simulation_runs
    (agent_id, configuration_id, origin, status, input, actor, expires_at, result)
    select ${self}, id, 'playground', 'queued', 'What is on example.com?', ${actor}, now(),
      ${sql.json({ steps: [], actions: [], error: null })}
    from agent_configurations where agent_id = ${self} returning id`;
  const offered: string[][] = [];
  const steps: (number | undefined)[] = [];
  const call: ModelCall = async (request) => {
    offered.push(Object.keys(request.tools ?? {}));
    steps.push(request.maxToolSteps);
    return {
      decision: { relevant: true, priority: 0.5, reason: 'Look it up.', actions: [], answer: null },
      inputTokens: 0,
      outputTokens: 0,
    };
  };
  const previous = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'fixture-browser-lookup';
  try {
    await processSimulationRunForOrigin(run!.id, 'playground', () => call);
  } finally {
    if (previous === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previous;
  }
  expect(offered.length).toBeGreaterThan(0);
  expect(offered.every((tools) => tools.includes('browser_task'))).toBe(true);
  // Reading a page and then acting on it, or reading two sites, takes more than one round.
  expect(steps.every((count) => (count ?? 0) > 1)).toBe(true);
});
