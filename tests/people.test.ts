import { afterAll, beforeAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { budgetDefaults } from '@/lib/budgets';
import { db } from '@/lib/db';
import { recipientConsentFailure } from '@/lib/policy/consent';
import { claimJobs, completeJob } from '@/lib/queue/jobs';
import { processEmailReceiveJob } from '@/lib/runtime/email/receive';
import { EMAIL_RECEIVE_JOB } from '@/lib/runtime/email/settings';
import { searchConversations } from '@/lib/runtime/people/conversations';
import { getPersonContextForAgent, listPersonInteractions } from '@/lib/runtime/people/history';
import { rememberXPosts } from '@/lib/runtime/x/posts';
import { persistReceivedEmail } from '@/lib/server/email-mutations';
import { saveAgentMemory } from '@/lib/server/memory-mutations';
import { selectAgentMemoryEvidence, selectPersonMemories } from '@/lib/server/memory-queries';
import { removePersonLink, savePersonLink } from '@/lib/server/people-mutations';

import { act, type Call, mission } from './session-harness';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
const sql = postgres(databaseUrl);
const admin = 'people-admin@example.test';
const worker = 'people-test-worker';
const signal = new AbortController().signal;
const agentIds: string[] = [];
const identityKeys: string[] = [];
const previousEnv = {
  databaseUrl: process.env.DATABASE_URL,
  openRouterKey: process.env.OPENROUTER_API_KEY,
};

beforeAll(() => {
  process.env.DATABASE_URL = databaseUrl;
  process.env.OPENROUTER_API_KEY = 'fixture-key';
});

afterAll(async () => {
  if (previousEnv.databaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousEnv.databaseUrl;
  if (previousEnv.openRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = previousEnv.openRouterKey;
  try {
    for (const id of agentIds) {
      await sql`delete from email_messages where agent_id = ${id}`;
      await sql`delete from source_events where agent_id = ${id}`;
      await sql`delete from usage_counters where agent_id = ${id}`;
      await sql`delete from policy_decisions where agent_id = ${id}`;
      await sql`delete from action_intents where agent_id = ${id}`;
      await sql`delete from simulation_runs where agent_id = ${id}`;
      await sql`delete from jobs where payload->>'agentId' = ${id}`;
      await sql`delete from agent_configurations where agent_id = ${id}`;
      await sql`delete from agents where id = ${id}`;
    }
    const identityRows = await sql<{ id: string; person_id: string; home_person_id: string }[]>`
      select id, person_id, home_person_id from person_identities where identity_key in ${sql(identityKeys)}
    `;
    if (identityRows.length) {
      const ids = identityRows.map(({ id }) => id);
      const people = [
        ...new Set(
          identityRows.flatMap(({ person_id, home_person_id }) => [person_id, home_person_id]),
        ),
      ];
      await sql`delete from person_link_rejections where first_identity_id in ${sql(ids)} or second_identity_id in ${sql(ids)}`;
      await sql`delete from person_identity_changes where identity_id in ${sql(ids)}`;
      await sql`delete from person_identities where id in ${sql(ids)}`;
      await sql`delete from people where id in ${sql(people)}`;
    }
  } finally {
    await sql.end();
  }
});

async function agent(name: string) {
  const id = randomUUID();
  agentIds.push(id);
  const address = `${id}@inbound.example.test`;
  const budgets = { ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null };
  await sql`insert into agents (id, name, mission, budgets) values (${id}, ${name}, 'Help customers', ${sql.json(budgets)})`;
  await sql`insert into agent_configurations (agent_id, version, config, actor)
    select ${id}, 1, config || jsonb_build_object('name', ${name}::text, 'xSearchQuery', '*'), ${admin} from templates where id = 'support'`;
  await sql`insert into email_mailboxes (agent_id, address, enabled) values (${id}, ${address}, true)`;
  return { id, address };
}

function delivery(to: string, sender: string, subject: string) {
  return {
    type: 'email.received' as const,
    data: {
      email_id: randomUUID(),
      created_at: new Date().toISOString(),
      to: [to],
      from: sender,
      subject,
    },
  };
}

async function receive(agentId: string, resendId: string, body: string) {
  const [job] = (
    await claimJobs({ workerId: worker, types: [EMAIL_RECEIVE_JOB], limit: 100 })
  ).filter(({ payload }) => payload.agentId === agentId);
  expect(job).toBeDefined();
  await processEmailReceiveJob(job, worker, signal, (id) => {
    expect(id).toBe(resendId);
    return Promise.resolve({ body, messageId: null, inReplyTo: [], referenceIds: [] });
  });
  await completeJob(job.id, worker);
  const [source] = await sql<{ id: string; thread_id: string; person_identity_id: string }[]>`
    select id, thread_id, person_identity_id from email_messages
    where agent_id = ${agentId} and resend_email_id = ${resendId}
  `;
  return source;
}

/** A post the agent read. Returns its record, and whether it was new. */
async function observe(
  agentId: string,
  id: string,
  authorId: string,
  handle: string,
  text: string,
) {
  const find = async () =>
    (
      await sql<{ id: string }[]>`select id from source_events
        where agent_id = ${agentId} and provider = 'x' and provider_event_id = ${id}`
    ).at(0);
  const before = await find();
  await rememberXPosts({ agentId, simulated: false, manualReview: false, signal }, [
    {
      id,
      authorId,
      authorUsername: handle,
      text,
      raw: { id, lang: 'en' },
      createdAt: new Date().toISOString(),
    },
  ]);
  return { id: (await find())!.id, inserted: !before };
}

/** What the agent's mission gets back from these calls. */
const use = async (agentId: string, ...calls: Call[]) =>
  (await act(sql, await mission(agentId), calls)).results;
const recall = async (agentId: string, person: string) => {
  const [found] = await use(agentId, ['search_memory', { person }]);
  return found.untrustedResults as Record<string, unknown>[];
};

async function identityFor(channel: string, key: string) {
  const [row] = await sql<
    { id: string; person_id: string; revision: number; link_state: string }[]
  >`
    select id, person_id, revision, link_state from person_identities where channel = ${channel} and identity_key = ${key}
  `;
  expect(row).toBeDefined();
  return row;
}

test('person facts follow current evidence identities and stay private to the learning agent', async () => {
  const sarah = await agent('Sarah');
  const john = await agent('John');
  const author = `x-${randomUUID()}`;
  const sender = `riley-${randomUUID()}@example.test`;
  identityKeys.push(sender, author);
  const inbound = delivery(sarah.address, `Riley <${sender}>`, 'Nice to meet you');
  await persistReceivedEmail(inbound);
  const quote = 'I work at Acme as a Staff Engineer.';
  const thirdParty = 'Jordan works at Other Co.';
  const email = await receive(sarah.id, inbound.data.email_id, `${thirdParty} ${quote}`);
  const learn = (field: string, value: string, words: string): Call => [
    'save_memory',
    { kind: 'person', field, value, source: email.id, quote: words },
  ];
  // Saved twice, and what the author says of someone else is not a fact about the author.
  const saved = [learn('company', 'Acme', quote), learn('job_title', 'Staff Engineer', quote)];
  const [refused] = await use(sarah.id, learn('company', 'Other Co', thirdParty), ...saved);
  expect(refused).toHaveProperty('error');
  await use(sarah.id, ...saved);
  const memories = await sql<
    { id: string; revision: string; person_field: string; person_value: string; fact: string }[]
  >`
    SELECT id, revision, person_field, person_value, fact FROM agent_memories
    WHERE agent_id = ${sarah.id} ORDER BY person_field`;
  expect(
    memories.map(({ person_field, person_value, fact }) => [person_field, person_value, fact]),
  ).toEqual([
    ['company', 'Acme', 'Riley works at Acme.'],
    ['job_title', 'Staff Engineer', 'Riley’s job title is Staff Engineer.'],
  ]);
  const [company] = memories;
  expect(await selectAgentMemoryEvidence(sarah.id, company.id, company.revision)).toMatchObject({
    quote,
    source: { id: email.id, href: expect.stringContaining(`emailMessage=${email.id}`) },
  });
  expect(await selectAgentMemoryEvidence(john.id, company.id, company.revision)).toBeNull();

  const post = await observe(sarah.id, '201', author, 'riley', 'Riley works at Acme?');
  expect(await recall(sarah.id, post.id)).toEqual([]);
  // Without the person, the facts about them stay out of a search.
  const [byWords] = await use(sarah.id, ['search_memory', { query: 'Riley Acme' }]);
  expect(byWords.untrustedResults).toEqual([]);
  const x = await identityFor('x', author);
  const mail = await identityFor('email', sender);
  const identity = { id: x.id, revision: x.revision, sourceId: post.id };
  expect(
    await savePersonLink(admin, {
      identity,
      target: { id: mail.id, revision: mail.revision, sourceId: email.id },
      reason: 'Confirmed Riley owns this X account.',
    }),
  ).toEqual({ message: 'Identity linked.' });
  expect(await recall(sarah.id, post.id)).toMatchObject([
    { fact: 'Riley works at Acme.', personFact: { field: 'company', value: 'Acme' } },
    { personFact: { field: 'job_title', value: 'Staff Engineer' } },
  ]);
  const johns = await observe(john.id, '202', author, 'riley', 'Riley works at Acme.');
  expect(await recall(john.id, johns.id)).toEqual([]);
  expect(await selectPersonMemories(sarah.id, mail.person_id)).toHaveLength(2);
  expect(await selectPersonMemories(john.id, mail.person_id)).toHaveLength(0);

  const edit = { agentId: sarah.id, id: company.id, revision: company.revision };
  const dates = { expiresOn: null, reviewOn: null };
  expect(await saveAgentMemory(admin, edit, { fact: 'Free text', ...dates })).toHaveProperty(
    'error',
  );
  expect(await saveAgentMemory(admin, edit, { personValue: 'Acme Labs', ...dates })).toHaveProperty(
    'message',
  );
  expect(await recall(sarah.id, post.id)).toMatchObject([
    { fact: 'Riley works at Acme Labs.', personFact: { value: 'Acme Labs' } },
    { topic: 'Job title' },
  ]);

  const linked = await identityFor('x', author);
  expect(
    await removePersonLink(admin, {
      identity: { ...identity, revision: linked.revision },
      reason: 'This is a different Riley.',
    }),
  ).toEqual({ message: 'Identity unlinked.' });
  expect(await recall(sarah.id, post.id)).toEqual([]);
  expect(await selectPersonMemories(sarah.id, x.person_id)).toHaveLength(0);
  const own = await selectPersonMemories(sarah.id, mail.person_id);
  const corrected = own.find(({ id }) => id === company.id)!;
  expect(corrected.value).toBe('Acme Labs');
  expect(await selectAgentMemoryEvidence(sarah.id, company.id, corrected.revision)).toMatchObject({
    quote,
    source: { id: email.id },
  });

  expect(
    await saveAgentMemory(
      admin,
      { ...edit, revision: corrected.revision },
      { personValue: 'Acme Labs', expiresOn: '2000-01-01', reviewOn: null },
    ),
  ).toHaveProperty('message');
  expect((await selectPersonMemories(sarah.id, mail.person_id)).map(({ topic }) => topic)).toEqual([
    'Job title',
  ]);
  expect(await recall(sarah.id, email.id)).toMatchObject([
    { topic: 'Job title', personFact: { value: 'Staff Engineer' } },
  ]);
});

test('known identities deduplicate repeated activity and keep private context isolated through admin link and unlink', async () => {
  const suffix = randomUUID();
  const sender = `riley-${suffix}@example.test`;
  const author = `x-${suffix}`;
  identityKeys.push(sender, author);
  const first = await agent('People support');
  const second = await agent('People research');
  const firstDelivery = delivery(
    first.address,
    `"Riley" <${sender.toUpperCase()}>`,
    'Support interaction',
  );
  await Promise.all([persistReceivedEmail(firstDelivery), persistReceivedEmail(firstDelivery)]);
  const emailA = await receive(first.id, firstDelivery.data.email_id, 'I need a paper invoice.');
  const secondDelivery = delivery(second.address, sender, 'Research conversation');
  await persistReceivedEmail(secondDelivery);
  const emailB = await receive(
    second.id,
    secondDelivery.data.email_id,
    'I prefer a Friday demonstration.',
  );
  expect(emailA.person_identity_id).toBe(emailB.person_identity_id);
  const email = await identityFor('email', sender);
  // Notes that runs wrote stay readable, for the agent that wrote them.
  const note = (agentId: string, source: object, summary: string) =>
    sql`insert into person_relationship_notes ${sql({ agent_id: agentId, summary, excerpt: summary, ...source })}`;
  await note(first.id, { email_message_id: emailA.id }, 'Needs a paper invoice.');
  await note(second.id, { email_message_id: emailB.id }, 'Prefers Fridays.');

  const [xA, xB] = await Promise.all([
    observe(first.id, '100', author, 'riley_first', 'I prefer text updates.'),
    observe(second.id, '100', author, 'riley_first', 'I prefer text updates.'),
  ]);
  expect(xA.inserted && xB.inserted).toBe(true);
  const x = await identityFor('x', author);
  expect((await getPersonContextForAgent(first.id, x.person_id)).notes).toHaveLength(0);

  await sql`insert into recipient_consents (agent_id, recipient, scope, evidence, granted, actor)
    values (${first.id}, ${sender}, 'escalate', 'Recipient refusal fixture', false, ${admin})`;
  const linkInput = {
    identity: { id: x.id, revision: x.revision, sourceId: xA.id },
    target: { id: email.id, revision: email.revision, sourceId: emailA.id },
    reason: 'The sources show the same contact.',
  };
  expect(await savePersonLink(admin, linkInput)).toEqual({ message: 'Identity linked.' });
  expect(await savePersonLink(admin, linkInput)).toHaveProperty('error');
  expect((await identityFor('x', author)).person_id).toBe(email.person_id);
  expect(
    (await observe(first.id, '100', author, 'riley_first', 'I prefer text updates.')).inserted,
  ).toBe(false);
  const later = await observe(first.id, '101', author, 'riley_renamed', 'A new X interaction.');
  await note(first.id, { source_event_id: later.id }, 'A private X relationship note.');
  const laterDelivery = delivery(second.address, sender, 'Later email');
  await persistReceivedEmail(laterDelivery);
  await receive(second.id, laterDelivery.data.email_id, 'Checking in.');

  // One person across channels, and each agent sees only its own conversations with them.
  const seen = async (agentId: string, person: string) =>
    JSON.stringify(await use(agentId, ['search_conversations', { person }]));
  const firstSees = await seen(first.id, emailA.id);
  for (const own of ['A new X interaction.', 'Support interaction', 'Needs a paper invoice.'])
    expect(firstSees).toContain(own);
  for (const foreign of ['Research conversation', 'Prefers Fridays.'])
    expect(firstSees).not.toContain(foreign);
  const secondSees = await seen(second.id, emailB.id);
  for (const own of ['I prefer text updates.', 'Research conversation', 'Prefers Fridays.'])
    expect(secondSees).toContain(own);
  for (const foreign of ['A new X interaction.', 'Support interaction', 'Needs a paper invoice.'])
    expect(secondSees).not.toContain(foreign);

  const workspace = await listPersonInteractions(email.person_id, 1);
  const sharedPost = workspace.interactions.filter(
    ({ title }) => title === 'I prefer text updates.',
  );
  expect(sharedPost).toHaveLength(1);
  expect(sharedPost[0].sources.map(({ agentId }) => agentId).sort()).toEqual(
    [first.id, second.id].sort(),
  );
  expect(workspace.interactions.map(({ title }) => title)).toContain('A new X interaction.');
  expect(workspace.interactions.map(({ title }) => title)).toContain('Later email');
  const own = await getPersonContextForAgent(first.id, email.person_id);
  const other = await getPersonContextForAgent(second.id, email.person_id);
  expect(own.notes.map(({ summary }) => summary)).toEqual([
    'A private X relationship note.',
    'Needs a paper invoice.',
  ]);
  expect(other.notes.map(({ summary }) => summary)).toEqual(['Prefers Fridays.']);
  expect(own.interactions.map(({ title }) => title)).not.toContain('Research conversation');
  expect(other.interactions.map(({ title }) => title)).not.toContain('Support interaction');
  const linked = await identityFor('x', author);
  expect(
    await removePersonLink(admin, {
      identity: { ...linkInput.identity, revision: linked.revision },
      reason: 'Wrong account.',
    }),
  ).toEqual({ message: 'Identity unlinked.' });
  expect(
    (await listPersonInteractions(email.person_id, 1)).interactions.every(
      ({ kind }) => kind === 'email',
    ),
  ).toBe(true);
  expect((await listPersonInteractions(x.person_id, 1)).interactions).toHaveLength(2);
  expect(
    (await getPersonContextForAgent(first.id, x.person_id)).notes.map(({ summary }) => summary),
  ).toEqual(['A private X relationship note.']);
  expect((await getPersonContextForAgent(second.id, x.person_id)).notes).toHaveLength(0);
  expect(
    (await getPersonContextForAgent(second.id, email.person_id)).notes.map(
      ({ summary }) => summary,
    ),
  ).toEqual(['Prefers Fridays.']);
  const unlinked = await observe(first.id, '102', author, 'riley_renamed', 'Post after unlink.');
  const nowSees = await seen(first.id, unlinked.id);
  expect(nowSees).toContain('A private X relationship note.');
  expect(nowSees).not.toContain('Needs a paper invoice.');
  expect(
    await db().transaction((tx) =>
      recipientConsentFailure(tx, first.id, 'escalate', [sender], ['escalate']),
    ),
  ).toBe('A recipient declined or revoked consent for this action.');
  const [preserved] = await sql`select thread_id from email_messages where id = ${emailA.id}`;
  expect(preserved.thread_id).toBe(emailA.thread_id);
});

test('reciprocal claims reconcile automatically, roll back on conflict and respect admin unlink', async () => {
  const suffix = randomUUID();
  const sender = `match-${suffix}@example.test`;
  const author = `match-${suffix}`;
  const differentAuthor = `match-other-${suffix}`;
  const chatAuthor = `chat-${suffix}`;
  identityKeys.push(sender, author, differentAuthor, chatAuthor);
  const owner = await agent('Reconciliation fixture');
  const deliver = async (body: string) => {
    const event = delivery(owner.address, sender, 'Identity evidence');
    await persistReceivedEmail(event);
    return receive(owner.id, event.data.email_id, body);
  };

  const message = await deliver('Hello Orbit.\nMy X account: @match_riley');
  const email = await identityFor('email', sender);
  await observe(owner.id, '100', author, 'match_riley', 'I need reporting.');
  const x = await identityFor('x', author);
  expect(x.person_id).not.toBe(email.person_id);

  const chat = 'identity-test-chat';
  await sql`insert into source_events
    (agent_id, provider, provider_event_id, payload, text, author_id, author_username)
    values (${owner.id}, ${chat}, 'message-1', '{}',
      'A chat author has the same username as the X account.', ${chatAuthor}, 'match_riley')`;
  expect((await identityFor(chat, chatAuthor)).link_state).toBe('standalone');

  await observe(owner.id, '101', author, 'match_riley', `My email: ${sender}`);
  let current = await identityFor('x', author);
  expect(current).toMatchObject({ person_id: email.person_id, link_state: 'inferred' });
  await observe(owner.id, '102', author, 'renamed_riley', `My email is ${sender}.`);
  expect(await identityFor('x', author)).toMatchObject({
    person_id: email.person_id,
    link_state: 'inferred',
  });
  await observe(owner.id, '103', author, 'renamed_riley', 'My email: changed@example.test');
  expect(await identityFor('x', author)).toMatchObject({
    person_id: x.person_id,
    link_state: 'standalone',
  });
  await observe(owner.id, '104', author, 'match_riley', `My email: ${sender}`);
  expect((await identityFor('x', author)).link_state).toBe('inferred');

  await observe(
    owner.id,
    '105',
    differentAuthor,
    'match_riley',
    'A different account used this handle.',
  );
  expect((await identityFor('x', author)).link_state).toBe('standalone');
  await deliver('Find me on X at @renamed_riley.');
  await observe(owner.id, '106', author, 'renamed_riley', `My email: ${sender}`);
  current = await identityFor('x', author);
  expect(current.link_state).toBe('inferred');

  const [post] = await sql<
    { id: string }[]
  >`select id from source_events where agent_id = ${owner.id} and provider_event_id = '106'`;
  const linkedIdentity = { id: current.id, revision: current.revision, sourceId: post.id };
  expect(
    await removePersonLink(admin, { identity: linkedIdentity, reason: 'Claims were misleading.' }),
  ).toEqual({ message: 'Identity unlinked.' });
  await observe(owner.id, '107', author, 'renamed_riley', `My email: ${sender}`);
  current = await identityFor('x', author);
  expect(current).toMatchObject({ person_id: x.person_id, link_state: 'standalone' });

  expect(
    await savePersonLink(admin, {
      identity: { id: current.id, revision: current.revision, sourceId: post.id },
      target: { id: email.id, revision: email.revision, sourceId: message.id },
      reason: 'Reviewed with the contact.',
    }),
  ).toEqual({ message: 'Identity linked.' });
  await observe(owner.id, '108', author, 'renamed_riley', 'My email: changed@example.test');
  expect(await identityFor('x', author)).toMatchObject({
    person_id: email.person_id,
    link_state: 'confirmed',
  });
  const changes =
    await sql`select action, evidence from person_identity_changes where identity_id = ${x.id}`;
  expect(changes.map(({ action }) => action)).toEqual(
    expect.arrayContaining(['infer', 'rollback', 'unlink', 'confirm']),
  );
  expect(changes.every(({ evidence }) => evidence.length > 0)).toBe(true);
});

test('a search returns the text around a late match', async () => {
  const owner = await agent('History excerpts');
  const author = randomUUID();
  identityKeys.push(author);
  const body = `${'Unrelated background. '.repeat(120)}The Cobalt milestone is Friday.`;
  await observe(owner.id, '150', author, 'riley_late', body);
  const [match, ...others] = await searchConversations(owner.id, { query: 'Cobalt' });
  expect(others).toEqual([]);
  expect(match.excerpt).toContain('The Cobalt milestone is Friday');
  expect(match.excerpt.length).toBeLessThan(body.length / 2);
});

test('a delivered X reply appears in the history of the person it answered', async () => {
  const author = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  identityKeys.push(author);
  const owner = await agent('X reply history');
  await observe(owner.id, '200', author, 'riley_x', 'Can you help with onboarding?');
  const [run] = await sql<{ id: string }[]>`
    insert into simulation_runs (agent_id, configuration_id, input, origin, channel, actor, result, status, expires_at)
    select ${owner.id}, id, 'Fixture', 'channel', 'x', ${admin}, '{}', 'completed', now()
    from agent_configurations where agent_id = ${owner.id} returning id`;
  await sql`update source_events set run_id = ${run.id}
    where agent_id = ${owner.id} and provider_event_id = '200'`;
  const answered = async (body: string, by: { run_id: string } | { session_id: string }) => {
    const [intent] = await sql<{ id: string }[]>`insert into action_intents ${sql({
      agent_id: owner.id,
      action_type: 'x.reply',
      recipients: sql.json([`x:${author}`]) as never,
      payload: sql.json({}) as never,
      idempotency_key: randomUUID(),
      decision: 'allow',
      ...by,
    })} returning id`;
    await sql`
      insert into outbound_actions (agent_id, intent_id, action_type, status, idempotency_key, body, provider, provider_message_id, completed_at)
      values (${owner.id}, ${intent.id}, 'x.reply', 'sent', ${randomUUID()}, ${body}, 'x', '90001', now())`;
    return intent.id;
  };
  const fromRun = await answered('Happy to help.', { run_id: run.id });
  const fromSession = await answered('One more thing.', { session_id: await mission(owner.id) });
  const identity = await identityFor('x', author);
  const sent = async () =>
    (await listPersonInteractions(identity.person_id, 1)).interactions.filter(({ sent }) => sent);
  expect(
    (await sent()).map(({ kind, channel, title }) => [kind, channel, title]).toSorted(),
  ).toEqual([
    ['reply', 'x', 'Happy to help.'],
    ['reply', 'x', 'One more thing.'],
  ]);
  const scoped = await getPersonContextForAgent(owner.id, identity.person_id);
  expect(scoped.interactions.filter((entry) => entry.sent)).toHaveLength(2);

  await sql`update action_intents set recipients = ${sql.json(['x:999999'])}
    where id in ${sql([fromRun, fromSession])}`;
  expect(await sent()).toHaveLength(0);
});
