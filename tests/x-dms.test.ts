import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';

import './shim-server-only';

import { budgetDefaults } from '@/lib/budgets';
import { claimJobs, completeJob, releaseClaim } from '@/lib/queue/jobs';
import type { JobRecord } from '@/lib/queue/types';
import { processOutboundJob } from '@/lib/runtime/outbound/process';
import { CHANNEL_OUTBOUND_JOB } from '@/lib/runtime/outbound/types';
import { DM_ACTION, DM_POLL, replyText } from '@/lib/runtime/x/dm/input';
import { processDmPoll } from '@/lib/runtime/x/dm/poll';
import { reviewProposedAction } from '@/lib/server/policy-mutations';
import { saveDmSettings } from '@/lib/server/x-dm';
import { disconnectXReplyAccount } from '@/lib/server/x-reply-connection';

import {
  admin as actor,
  call,
  finish,
  inbox,
  resetXApi,
  seed,
  signal,
  sql,
  start,
  worker,
  xApi,
} from './x-session-harness';

beforeAll(start);
beforeEach(resetXApi);
afterAll(async () => {
  await sql`DELETE FROM do_not_contact WHERE recipient='x:99999999999'`;
  await sql`DELETE FROM audit WHERE actor='system:x-dm' AND action LIKE '%x:99999999999%'`;
  await finish();
});

async function agent(mode: 'approval' | 'automatic' | 'disabled', live = true) {
  const seeded = await seed({
    lifecycle: live ? 'live' : 'shadow',
    scopes: ['dm.read', 'dm.write'],
    config: { routines: { 'x_dm.inbox': { delaySeconds: 0 } } },
  });
  await saveDmSettings(actor, seeded.id, seeded.connectionId, true, mode);
  await sql`UPDATE jobs SET priority=1000000 WHERE type=${DM_POLL} AND payload->>'agentId'=${seeded.id}`;
  const [poll] = await claimJobs({ workerId: worker, types: [DM_POLL], limit: 1, leaseMs: 300000 });
  expect(poll?.payload.agentId).toBe(seeded.id);
  return { ...seeded, poll };
}
type DmAgent = Awaited<ReturnType<typeof agent>>;
function msg(account: string, id: number, text: string, self = false, age = 0) {
  return {
    id: String(id),
    event_type: 'MessageCreate',
    dm_conversation_id: account + '-99999999999',
    sender_id: self ? account : '99999999999',
    text,
    created_at: new Date(Date.now() + age).toISOString(),
  };
}
async function poll(a: DmAgent, data: ReturnType<typeof msg>[], next?: string) {
  xApi.answer = (_url, _body, _method, token) => {
    expect(token).toBe('fixture-user-token');
    return { data, meta: { next_token: next } };
  };
  return processDmPoll(a.poll, signal);
}
const message = async (a: DmAgent, event: number) => {
  const [row] =
    await sql`SELECT * FROM x_dm_messages WHERE agent_id=${a.id} AND event_id=${String(event)}`;
  return row;
};
/** The agent answers a message it received. */
async function answer(a: DmAgent, event: number, text = 'Fixture response') {
  const { id } = await message(a, event);
  return (await call(a, 'x_dm_reply', { messageId: id, text })).result;
}
async function outbound(a: DmAgent) {
  await sql`UPDATE jobs SET priority=1000000,available_at=now()-interval '1 second'
    WHERE type=${CHANNEL_OUTBOUND_JOB} AND status='pending' AND payload->>'agentId'=${a.id}`;
  const [job] = await claimJobs({ workerId: worker, types: [CHANNEL_OUTBOUND_JOB], limit: 1 });
  expect(job?.payload.agentId).toBe(a.id);
  return job;
}
const delivery = async (job: JobRecord) => {
  const [row] =
    await sql`SELECT * FROM outbound_actions WHERE id=${String(job.payload.outboundId)}`;
  return row;
};
async function dispatch(job: JobRecord, transport: () => unknown) {
  let writes = 0;
  xApi.answer = async (url, _body, method) => {
    if (method === 'POST') {
      writes++;
      return transport();
    }
    expect(url.pathname).toContain('/dm_events');
    const [source] =
      await sql`SELECT m.account_id,m.event_id,m.body FROM outbound_actions o JOIN x_dm_messages m ON m.intent_id=o.intent_id WHERE o.id=${String(job.payload.outboundId)}`;
    return {
      meta: {},
      data: [msg(source.account_id, Number(source.event_id), source.body)],
    };
  };
  const result = await processOutboundJob(job, signal);
  if (result?.deferUntil) await releaseClaim(job.id, worker);
  else await completeJob(job.id, worker, undefined, job);
  return writes;
}
const refused = () => {
  throw Error('unexpected dispatch');
};

test('private history, duplicate pages, two accounts, opt-out and scoped Shadow approval', async () => {
  const a = await agent('approval', false),
    b = await agent('disabled');
  await poll(b, [msg(b.account, 101, 'private to B')]);
  await poll(
    a,
    [
      msg(a.account, 102, 'question'),
      { ...msg(a.account, 103, 'group'), dm_conversation_id: '98765' },
    ],
    'next',
  );
  // The history of the conversation comes first, so the agent hears nothing yet.
  expect(await inbox(a)).toHaveLength(0);
  const history = msg(a.account, 101, 'earlier answer', true, -86400000);
  await poll(a, [history, msg(a.account, 100, 'imported question', false, -86400100)]);
  await poll(a, [history, msg(a.account, 102, 'question')]);
  const events = await inbox(a);
  expect(events).toHaveLength(1);
  expect(JSON.parse(events[0].body)).toMatchObject({ text: 'question' });
  const { thread_id: threadId } = await message(a, 102);
  const read = JSON.stringify((await call(a, 'x_read_dms', { threadId })).result);
  expect(read).toContain('earlier answer');
  expect(read).toContain('imported question');
  expect(read).not.toContain('private to B');
  const { thread_id: foreign } = await message(b, 101);
  expect(JSON.stringify((await call(a, 'x_read_dms', { threadId: foreign })).result)).not.toContain(
    'private to B',
  );
  // Imported history is not a message to answer.
  expect(await answer(a, 100)).toHaveProperty('error');

  await answer(a, 102);
  const received = await message(a, 102);
  const [intent] = await sql`SELECT * FROM action_intents WHERE id=${received.intent_id}`;
  expect(intent.review_status).toBe('pending');
  expect(JSON.stringify(intent.payload)).not.toContain('Fixture response');
  expect(
    await sql`SELECT DISTINCT identity_id FROM x_dm_threads WHERE agent_id IN (${a.id},${b.id})`,
  ).toHaveLength(1);
  expect(await sql`SELECT id FROM x_dm_messages WHERE agent_id=${a.id}`).toHaveLength(3);
  const review = () =>
    reviewProposedAction(actor, a.id, intent.id, 'approved', {
      dmReview: { threadId, draft: 'Approved response' },
    });
  expect(await review()).toHaveProperty('error');
  await sql`UPDATE agents SET lifecycle='live' WHERE id=${a.id}`;
  expect(await review()).toHaveProperty('message');
  await poll(a, [msg(a.account, 104, 'Please do not contact me')]);
  const job = await outbound(a);
  expect(await dispatch(job, refused)).toBe(0);
  expect((await delivery(job)).status).toBe('blocked');
  // The request reaches every agent, whichever one was told. Later fixtures share this peer.
  const [entry] =
    await sql`DELETE FROM do_not_contact WHERE recipient='x:99999999999' RETURNING agent_id`;
  expect(entry).toMatchObject({ agent_id: a.id });
});

test('automatic Live reply, paused dispatch, uncertain echo and account replacement', async () => {
  const a = await agent('automatic');
  await poll(a, [msg(a.account, 201, 'question')]);
  expect(await answer(a, 201)).toMatchObject({ status: 'queued' });
  const job = await outbound(a);
  expect(
    await dispatch(job, () => {
      throw Error('connection lost after provider accepted');
    }),
  ).toBe(1);
  await poll(a, [msg(a.account, 202, replyText('Fixture response'), true)]);
  expect(await delivery(job)).toMatchObject({ status: 'sent', provider_message_id: '202' });
  await poll(a, [msg(a.account, 204, 'confirm receipt')]);
  await answer(a, 204);
  expect(
    await dispatch(await outbound(a), () => ({
      data: { dm_event_id: '9000', dm_conversation_id: a.account + '-99999999999' },
    })),
  ).toBe(1);
  expect(await message(a, 9000)).toMatchObject({
    sender_id: a.account,
    body: replyText('Fixture response'),
  });
  for (const [index, gate] of ['global', 'agent', 'budget', 'scope', 'account'].entries()) {
    await poll(a, [msg(a.account, 205 + index, 'another question')]);
    await answer(a, 205 + index);
    const send = await outbound(a);
    if (gate === 'global') await sql`UPDATE controls SET paused=true WHERE id=1`;
    if (gate === 'agent') await sql`UPDATE agents SET lifecycle='paused' WHERE id=${a.id}`;
    if (gate === 'budget')
      await sql`UPDATE agents SET budgets=jsonb_set(budgets,'{dailyOutboundActions}','0') WHERE id=${a.id}`;
    if (gate === 'scope')
      await sql`UPDATE x_reply_credentials SET oauth_scopes='{}' WHERE agent_id=${a.id}`;
    if (gate === 'account')
      await sql`UPDATE x_reply_credentials SET user_id=${a.account + '9'},connection_id=gen_random_uuid() WHERE agent_id=${a.id}`;
    expect(await dispatch(send, refused)).toBe(0);
    const waits = gate === 'global' || gate === 'agent';
    expect((await delivery(send)).status).toBe(waits ? 'queued' : 'blocked');
    await sql`UPDATE controls SET paused=false WHERE id=1`;
    await sql`UPDATE agents SET lifecycle='live',budgets=${sql.json({ ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null })} WHERE id=${a.id}`;
    await sql`UPDATE x_reply_credentials SET oauth_scopes=ARRAY['dm.read','dm.write'] WHERE agent_id=${a.id}`;
    if (waits)
      expect(
        await dispatch(await outbound(a), () => ({
          data: {
            dm_event_id: String(9001 + index),
            dm_conversation_id: a.account + '-99999999999',
          },
        })),
      ).toBe(1);
    // Nothing was sent, so the message waits for an answer again.
    if (gate === 'budget') {
      expect(await answer(a, 205 + index)).not.toHaveProperty('error');
      expect(
        await dispatch(await outbound(a), () => ({
          data: { dm_event_id: '9010', dm_conversation_id: a.account + '-99999999999' },
        })),
      ).toBe(1);
    }
  }
});

test('agents do not answer each other in direct messages', async () => {
  const a = await agent('automatic');
  await poll(a, [
    msg(a.account, 251, 'one'),
    msg(a.account, 252, 'two'),
    msg(a.account, 253, 'three'),
  ]);
  await answer(a, 251);
  const queued = await outbound(a);
  await sql`UPDATE x_dm_messages SET review_required=true WHERE agent_id=${a.id} AND event_id='252'`;
  await answer(a, 252);
  const { intent_id: waiting, thread_id: threadId } = await message(a, 252);
  const other = await seed();
  await sql`UPDATE x_reply_credentials SET user_id='99999999999' WHERE agent_id=${other.id}`;
  try {
    expect(await answer(a, 253)).toMatchObject({
      error: expect.stringContaining('Another Orbit agent'),
    });
    expect(
      await reviewProposedAction(actor, a.id, waiting, 'approved', {
        dmReview: { threadId, draft: 'Approved response' },
      }),
    ).toMatchObject({ error: expect.stringContaining('Another Orbit agent') });
    expect(await dispatch(queued, refused)).toBe(0);
    expect((await delivery(queued)).status).toBe('blocked');
  } finally {
    await sql`DELETE FROM x_reply_credentials WHERE agent_id=${other.id}`;
  }
});

test('poll respects rate resets, missing grants and a same-account reconnection', async () => {
  const a = await agent('disabled');
  const reset = Math.ceil(Date.now() / 1000) + 3600;
  xApi.answer = () =>
    new Response(null, { status: 429, headers: { 'x-rate-limit-reset': String(reset) } });
  const limited = await processDmPoll(a.poll, signal);
  expect(limited?.deferUntil.getTime()).toBeGreaterThanOrEqual(reset * 1000 - 1);
  await sql`UPDATE x_reply_credentials SET oauth_scopes=ARRAY['tweet.read','tweet.write','users.read'] WHERE agent_id=${a.id}`;
  xApi.requests = [];
  await poll(a, [msg(a.account, 301, 'fixture')]);
  expect(xApi.requests).toHaveLength(0);
  await sql`UPDATE x_reply_credentials SET oauth_scopes=ARRAY['dm.read','dm.write'] WHERE agent_id=${a.id}`;
  await poll(a, [msg(a.account, 301, 'fixture')]);
  expect(xApi.requests).toHaveLength(1);
  expect((await message(a, 301)).status).toBe('History');
  expect(await inbox(a)).toHaveLength(0);
});

test('a queued DM waits until the newer messages of its conversation are read', async () => {
  const a = await agent('automatic');
  await poll(a, [msg(a.account, 402, 'second question')]);
  await answer(a, 402);
  const send = await outbound(a);
  await poll(a, [msg(a.account, 403, 'account context', true)], 'next-page');
  expect(await processOutboundJob(send, signal)).toHaveProperty('deferUntil');
  expect((await delivery(send)).status).toBe('queued');
  await poll(a, [msg(a.account, 402, 'second question')]);
  expect(
    await dispatch(send, () => ({
      data: { dm_event_id: '404', dm_conversation_id: a.account + '-99999999999' },
    })),
  ).toBe(1);
});

test('an unconfirmed DM holds the last budget slot and reconciliation charges the dispatch day', async () => {
  const a = await agent('automatic');
  await sql`UPDATE agents SET budgets=jsonb_set(budgets,'{dailyOutboundActions}','1') WHERE id=${a.id}`;
  await poll(a, [msg(a.account, 501, 'first')]);
  await answer(a, 501);
  const first = await outbound(a);
  await dispatch(first, () => {
    throw Error('uncertain write');
  });
  await poll(a, [msg(a.account, 502, 'second')]);
  await answer(a, 502);
  const waiting = await outbound(a);
  xApi.requests = [];
  expect(await processOutboundJob(waiting, signal)).toHaveProperty('deferUntil');
  expect(xApi.requests).toHaveLength(0);
  const [prior] = await sql`UPDATE outbound_actions SET dispatched_at=now()-interval '1 day'
    WHERE id=${String(first.payload.outboundId)} RETURNING dispatched_at`;
  await poll(a, [
    {
      ...msg(a.account, 503, replyText('Fixture response'), true),
      created_at: new Date(prior.dispatched_at.getTime() + 1000).toISOString(),
    },
  ]);
  const [charged] =
    await sql`SELECT period_start::text FROM usage_counters WHERE agent_id=${a.id} AND period='day' AND outbound_actions=1`;
  expect(charged?.period_start).toBe(prior.dispatched_at.toISOString().slice(0, 10));
  expect(
    await dispatch(waiting, () => ({
      data: { dm_event_id: '504', dm_conversation_id: a.account + '-99999999999' },
    })),
  ).toBe(1);
});

test('automatic dispatch requires the original enablement and disconnect retires private approvals', async () => {
  const a = await agent('automatic');
  await poll(a, [msg(a.account, 601, 'queued automatically')]);
  await answer(a, 601);
  const waiting = await outbound(a);
  await saveDmSettings(actor, a.id, a.connectionId, true, 'approval');
  await saveDmSettings(actor, a.id, a.connectionId, true, 'automatic');
  expect(await dispatch(waiting, refused)).toBe(0);
  expect((await delivery(waiting)).status).toBe('blocked');
  await saveDmSettings(actor, a.id, a.connectionId, true, 'approval');
  await poll(a, [msg(a.account, 602, 'needs review')]);
  await answer(a, 602);
  expect(
    await sql`SELECT id FROM action_intents WHERE agent_id=${a.id} AND review_status='pending'`,
  ).toHaveLength(1);
  await disconnectXReplyAccount(actor, a.id, a.connectionId);
  const [retired] =
    await sql`SELECT review_status FROM action_intents WHERE agent_id=${a.id} AND review_status IS NOT NULL`;
  expect(retired.review_status).toBe('rejected');
  const [row] = await sql`SELECT enabled_tools FROM agents WHERE id=${a.id}`;
  expect(row.enabled_tools).not.toContain(DM_ACTION);
});

test('lookup retries an incomplete sender expansion and retains a long Unicode text DM', async () => {
  const a = await agent('disabled');
  const event = msg(a.account, 701, '🟦'.repeat(10000));
  xApi.answer = (url) => {
    const data = { data: [event], meta: {} };
    return url.searchParams.has('expansions')
      ? { ...data, errors: [{ title: 'Unavailable user' }] }
      : data;
  };
  await processDmPoll(a.poll, signal);
  expect(xApi.requests).toHaveLength(2);
  expect(xApi.requests[1].url.searchParams.has('expansions')).toBe(false);
  expect((await message(a, 701)).body).toBe(event.text);
});
