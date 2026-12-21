import { afterAll, expect, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { budgetDefaults } from '@/lib/budgets';
import { claimJobs, completeJob, releaseClaim } from '@/lib/queue/jobs';
import type { JobRecord } from '@/lib/queue/types';
import { processOutboundJob } from '@/lib/runtime/outbound/process';
import { CHANNEL_OUTBOUND_JOB } from '@/lib/runtime/outbound/types';
import { encryptSecret } from '@/lib/runtime/secrets';
import type { ModelCall } from '@/lib/runtime/simulation';
import { processDmEvaluation } from '@/lib/runtime/x/dm/evaluate';
import { DM_ACTION, DM_EVALUATE, DM_POLL, replyText } from '@/lib/runtime/x/dm/input';
import { processDmPoll } from '@/lib/runtime/x/dm/poll';
import { reviewProposedAction } from '@/lib/server/policy-mutations';
import { persistTregGrants } from '@/lib/server/research-mutations';
import { saveDmSettings } from '@/lib/server/x-dm';
import { disconnectXReplyAccount } from '@/lib/server/x-reply-connection';

const sql = postgres(
  process.env.TEST_DATABASE_URL ??
    process.env.DATABASE_URL ??
    'postgres://orbit:orbit_dev@localhost:5432/orbit_test',
);
const actor = 'dm-fixture@example.test',
  worker = 'dm-fixture-worker',
  signal = new AbortController().signal;
const ids: string[] = [];
const initialKey = process.env.ORBIT_ENCRYPTION_KEY;
const [controls] = await sql`SELECT paused FROM controls WHERE id=1`;
const fixtureKey = 'a'.repeat(64);
afterAll(async () => {
  for (const id of ids) {
    for (const table of [
      'policy_decisions',
      'outbound_actions',
      'action_intents',
      'usage_counters',
      'simulation_runs',
      'agent_configurations',
    ])
      await sql`DELETE FROM ${sql(table)} WHERE agent_id=${id}`;
    await sql`DELETE FROM jobs WHERE payload->>'agentId'=${id}`;
    await sql`DELETE FROM agents WHERE id=${id}`;
  }
  await sql`DELETE FROM do_not_contact WHERE recipient='x:999999'`;
  await sql`DELETE FROM audit WHERE actor='system:x-dm' AND action LIKE '%x:999999%'`;
  await sql`UPDATE controls SET paused=${controls!.paused} WHERE id=1`;
  if (initialKey === undefined) delete process.env.ORBIT_ENCRYPTION_KEY;
  else process.env.ORBIT_ENCRYPTION_KEY = initialKey;
  await sql.end();
});
async function agent(account: string, mode: 'approval' | 'automatic' | 'disabled', live: boolean) {
  const id = randomUUID(),
    connection = randomUUID();
  ids.push(id);
  process.env.ORBIT_ENCRYPTION_KEY = fixtureKey;
  const [template] = await sql`SELECT config FROM templates WHERE id='sales'`;
  await sql`INSERT INTO agents(id,name,mission,lifecycle,budgets) VALUES(${id},'DM fixture','DM fixture',${live ? 'live' : 'shadow'},${sql.json(budgetDefaults)})`;
  await sql`INSERT INTO agent_configurations(agent_id,version,config,actor) VALUES(${id},1,${sql.json({ ...template!.config, name: 'DM fixture', routines: { 'x_dm.inbox': { delaySeconds: 0 } } })},${actor})`;
  await sql`INSERT INTO x_reply_credentials(agent_id,user_id,username,connection_id,encrypted_token,oauth_scopes,ai_reply_approved_at,ai_reply_approved_by)
 VALUES(${id},${account},'dm_fixture',${connection},${encryptSecret('x-reply:' + id, 'token-' + account)},ARRAY['dm.read','dm.write'],now(),${actor})`;
  await saveDmSettings(actor, id, connection, true, mode);
  const [poll] = await claimJobs({ workerId: worker, types: [DM_POLL], limit: 1, leaseMs: 300000 });
  expect(poll?.payload.agentId).toBe(id);
  return { id, account, connection, poll: poll! };
}
function msg(account: string, id: number, text: string, self = false, age = 0) {
  return {
    id: String(id),
    event_type: 'MessageCreate',
    dm_conversation_id: account + '-999999',
    sender_id: self ? account : '999999',
    text,
    created_at: new Date(Date.now() + age).toISOString(),
  };
}
async function poll(
  a: Awaited<ReturnType<typeof agent>>,
  data: ReturnType<typeof msg>[],
  next?: string,
) {
  return processDmPoll(a.poll, signal, (async (_url: RequestInfo | URL, init?: RequestInit) => {
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer token-' + a.account);
    return Response.json({ data, meta: { next_token: next } });
  }) as typeof fetch);
}
type CheckDm = (input: string, tools: Parameters<ModelCall>[0]['tools']) => void;
const fixture = (check?: CheckDm, reply = true): ModelCall =>
  Object.assign(
    async ({ input, tools }: Parameters<ModelCall>[0]) => {
      check?.(input, tools);
      return {
        decision: {
          relevant: reply,
          priority: 1,
          reason: 'fixture',
          actions: reply ? [{ type: DM_ACTION, reason: 'fixture', draft: 'Fixture response' }] : [],
        },
        inputTokens: 1,
        outputTokens: 1,
        costMicros: 0,
      };
    },
    {
      quote: async () => ({
        upperBoundMicros: 0,
        endpoint: 'fixture',
        maxPrice: { prompt: 0, completion: 0, request: 0 },
      }),
    },
  );
async function evaluate(check?: CheckDm, reply = true) {
  const [job] = await claimJobs({ workerId: worker, types: [DM_EVALUATE], limit: 1 });
  expect(job).toBeDefined();
  await processDmEvaluation(job!, signal, fixture(check, reply));
  await completeJob(job!.id, worker, undefined, job);
}
async function outbound() {
  const [job] = await claimJobs({ workerId: worker, types: [CHANNEL_OUTBOUND_JOB], limit: 1 });
  expect(job).toBeDefined();
  return job!;
}
async function dispatch(job: JobRecord, transport: () => Promise<Response>) {
  let writes = 0;
  const mock = spyOn(globalThis, 'fetch').mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    if (init?.method === 'POST') {
      writes++;
      return transport();
    }
    expect(String(input)).toContain('/dm_events?');
    const [source] =
      await sql`SELECT m.account_id,m.event_id,m.body FROM outbound_actions o JOIN x_dm_messages m ON m.intent_id=o.intent_id WHERE o.id=${String(job.payload.outboundId)}`;
    return Response.json({
      meta: {},
      data: [msg(source!.account_id, Number(source!.event_id), source!.body)],
    });
  }) as typeof fetch);
  try {
    await processOutboundJob(job, signal);
    return writes;
  } finally {
    mock.mockRestore();
    await completeJob(job.id, worker, undefined, job);
  }
}

test('private history, duplicate pages, two accounts, opt-out and scoped Shadow approval', async () => {
  await sql`UPDATE controls SET paused=false WHERE id=1`;
  const a = await agent('500001', 'approval', false),
    b = await agent('500002', 'disabled', true);
  await poll(b, [msg(b.account, 101, 'private to B')]);
  await poll(
    a,
    [
      msg(a.account, 102, 'question'),
      { ...msg(a.account, 103, 'group'), dm_conversation_id: '98765' },
    ],
    'next',
  );
  expect(
    (await sql`SELECT id FROM jobs WHERE type=${DM_EVALUATE} AND payload->>'agentId'=${a.id}`)
      .length,
  ).toBe(0);
  const [received] =
    await sql`SELECT ingested_at FROM x_dm_messages WHERE agent_id=${a.id} AND event_id='102'`;
  expect(received?.ingested_at).toBeInstanceOf(Date);
  const history = msg(a.account, 101, 'earlier answer', true, -86400000);
  await poll(a, [history, msg(a.account, 100, 'imported question', false, -86400100)]);
  await poll(a, [history, msg(a.account, 102, 'question')]);
  const [timing] = await sql`SELECT received_at, eligible_at FROM routine_responses
    WHERE agent_id=${a.id} AND routine_id='x_dm.inbox'`;
  expect(timing).toMatchObject({
    received_at: received!.ingested_at,
    eligible_at: received!.ingested_at,
  });
  await persistTregGrants(actor, a.id, ['treg.people.search']);
  const [occupied] = await sql`INSERT INTO simulation_runs
    (agent_id, configuration_id, status, input, actor, expires_at, result)
    SELECT agent_id,id,'awaiting_approval','hold capacity',${actor},now()-interval '1 minute','{"steps":[],"actions":[]}'
    FROM agent_configurations WHERE agent_id=${a.id} LIMIT 1 RETURNING id`;
  const [waiting] = await claimJobs({ workerId: worker, types: [DM_EVALUATE], limit: 1 });
  const deferred = await processDmEvaluation(
    waiting!,
    signal,
    fixture(() => {
      throw Error('DM dispatched while at capacity');
    }),
  );
  expect(deferred?.deferUntil).toBeInstanceOf(Date);
  await releaseClaim(waiting!.id, worker, undefined, new Date(), waiting);
  await sql`DELETE FROM simulation_runs WHERE id=${occupied!.id}`;
  await evaluate((input, tools) => {
    expect(tools?.treg_people_search).toBeDefined();
    expect(input).toContain('earlier answer');
    expect(input).toContain('imported question');
    expect(input).not.toContain('private to B');
  });
  const [m] = await sql`SELECT * FROM x_dm_messages WHERE agent_id=${a.id} AND event_id='102'`;
  const [intent] = await sql`SELECT * FROM action_intents WHERE id=${m!.intent_id}`;
  expect(intent!.review_status).toBe('pending');
  expect(JSON.stringify(intent!.payload)).not.toContain('Fixture response');
  expect(
    (await sql`SELECT DISTINCT identity_id FROM x_dm_threads WHERE agent_id IN (${a.id},${b.id})`)
      .length,
  ).toBe(1);
  expect((await sql`SELECT id FROM x_dm_messages WHERE agent_id=${a.id}`).length).toBe(3);
  const review = () =>
    reviewProposedAction(actor, a.id, intent!.id, 'approved', {
      dmReview: { threadId: m!.thread_id, draft: 'Approved response' },
    });
  expect(await review()).toHaveProperty('error');
  await sql`UPDATE agents SET lifecycle='live' WHERE id=${a.id}`;
  expect(await review()).toHaveProperty('message');
  await poll(a, [msg(a.account, 104, 'Please do not contact me')]);
  expect(
    await dispatch(await outbound(), async () => {
      throw Error('unexpected dispatch');
    }),
  ).toBe(0);
  expect(
    (await sql`SELECT status FROM outbound_actions WHERE intent_id=${intent!.id}`)[0]?.status,
  ).toBe('blocked');
  // The request reaches every agent, whichever one was told. Later fixtures share this peer.
  const [entry] =
    await sql`DELETE FROM do_not_contact WHERE recipient='x:999999' RETURNING agent_id`;
  expect(entry).toMatchObject({ agent_id: a.id });
});

test('automatic Live reply, no action, paused dispatch, uncertain echo and account replacement', async () => {
  const a = await agent('500003', 'automatic', true);
  await poll(a, [msg(a.account, 201, 'question')]);
  await evaluate();
  let writes = 0;
  const job = await outbound();
  expect(
    await dispatch(job, async () => {
      writes++;
      throw Error('connection lost after provider accepted');
    }),
  ).toBe(1);
  await poll(a, [msg(a.account, 202, replyText('Fixture response'), true)]);
  expect(
    (
      await sql`SELECT status,provider_message_id FROM outbound_actions WHERE id=${String(job.payload.outboundId)}`
    )[0],
  ).toMatchObject({ status: 'sent', provider_message_id: '202' });
  expect(writes).toBe(1);
  await poll(a, [msg(a.account, 203, 'No response needed')]);
  await evaluate(undefined, false);
  expect(
    (await sql`SELECT status FROM x_dm_messages WHERE agent_id=${a.id} AND event_id='203'`)[0]
      ?.status,
  ).toBe('No action');
  await poll(a, [msg(a.account, 204, 'confirm receipt')]);
  await evaluate();
  const accepted = await outbound();
  expect(
    await dispatch(accepted, async () =>
      Response.json({ data: { dm_event_id: '9000', dm_conversation_id: a.account + '-999999' } }),
    ),
  ).toBe(1);
  expect(
    (
      await sql`SELECT sender_id,body FROM x_dm_messages WHERE agent_id=${a.id} AND event_id='9000'`
    )[0],
  ).toMatchObject({ sender_id: a.account, body: replyText('Fixture response') });
  for (const [index, gate] of ['global', 'agent', 'budget', 'scope', 'account'].entries()) {
    await poll(a, [msg(a.account, 205 + index, 'another question')]);
    await evaluate();
    const send = await outbound();
    if (gate === 'global') await sql`UPDATE controls SET paused=true WHERE id=1`;
    if (gate === 'agent') await sql`UPDATE agents SET lifecycle='paused' WHERE id=${a.id}`;
    if (gate === 'budget')
      await sql`UPDATE agents SET budgets=jsonb_set(budgets,'{dailyOutboundActions}','0') WHERE id=${a.id}`;
    if (gate === 'scope')
      await sql`UPDATE x_reply_credentials SET oauth_scopes='{}' WHERE agent_id=${a.id}`;
    if (gate === 'account')
      await sql`UPDATE x_reply_credentials SET user_id='500004',connection_id=gen_random_uuid() WHERE agent_id=${a.id}`;
    expect(
      await dispatch(send, async () => {
        throw Error('unexpected dispatch');
      }),
    ).toBe(0);
    expect(
      (
        await sql`SELECT status FROM outbound_actions WHERE id=${String(send.payload.outboundId)}`
      )[0]?.status,
    ).toBe('blocked');
    await sql`UPDATE controls SET paused=false WHERE id=1`;
    await sql`UPDATE agents SET lifecycle='live',budgets=${sql.json(budgetDefaults)} WHERE id=${a.id}`;
    await sql`UPDATE x_reply_credentials SET oauth_scopes=ARRAY['dm.read','dm.write'] WHERE agent_id=${a.id}`;
  }
});

test('poll respects rate resets, missing grants and a same-account reconnection', async () => {
  const a = await agent('500005', 'disabled', true);
  const reset = Math.ceil(Date.now() / 1000) + 3600;
  const limited = await processDmPoll(
    a.poll,
    signal,
    (async (_url: RequestInfo | URL) =>
      new Response(null, {
        status: 429,
        headers: { 'x-rate-limit-reset': String(reset) },
      })) as typeof fetch,
  );
  expect(limited?.deferUntil.getTime()).toBeGreaterThanOrEqual(reset * 1000 - 1);
  await sql`UPDATE x_reply_credentials SET oauth_scopes=ARRAY['tweet.read','tweet.write','users.read'] WHERE agent_id=${a.id}`;
  let calls = 0;
  const lookup = (async (_url: RequestInfo | URL) => {
    calls++;
    return Response.json({ data: [msg(a.account, 301, 'fixture')], meta: {} });
  }) as typeof fetch;
  await processDmPoll(a.poll, signal, lookup);
  expect(calls).toBe(0);
  await sql`UPDATE x_reply_credentials SET oauth_scopes=ARRAY['dm.read','dm.write'] WHERE agent_id=${a.id}`;
  await processDmPoll(a.poll, signal, lookup);
  expect(calls).toBe(1);
  expect((await sql`SELECT status FROM x_dm_messages WHERE agent_id=${a.id}`)[0]?.status).toBe(
    'History',
  );
});

test('worker recovery never repeats a paid DM call and resumes a saved decision', async () => {
  const a = await agent('500006', 'automatic', true);
  await poll(a, [msg(a.account, 401, 'question')]);
  const [job] = await claimJobs({ workerId: worker, types: [DM_EVALUATE], limit: 1 });
  let calls = 0;
  const interrupted = fixture(() => {
    calls++;
    throw new Error('provider outcome unknown');
  });
  await expect(processDmEvaluation(job!, signal, interrupted)).rejects.toThrow(
    'DM evaluation failed',
  );
  await processDmEvaluation(job!, signal, interrupted);
  expect(calls).toBe(1);
  const [row] =
    await sql`SELECT status FROM x_dm_messages WHERE agent_id=${a.id} AND event_id='401'`;
  expect(row?.status).toBe('Evaluation unconfirmed');
  await completeJob(job!.id, worker, undefined, job);
  await poll(a, [msg(a.account, 402, 'second question')]);
  // A previous worker durably saved its answer but stopped before authorization.
  await sql`UPDATE x_dm_messages SET status='Evaluated',draft=${replyText('Saved answer')} WHERE agent_id=${a.id} AND event_id='402'`;
  await evaluate(() => {
    throw Error('unexpected paid inference');
  });
  const send = await outbound();
  await poll(a, [msg(a.account, 403, 'account context', true)], 'next-page');
  expect(await processOutboundJob(send, signal)).toHaveProperty('deferUntil');
  expect(
    (await sql`SELECT status FROM outbound_actions WHERE id=${String(send.payload.outboundId)}`)[0]
      ?.status,
  ).toBe('queued');
  await poll(a, [msg(a.account, 402, 'second question')]);
  expect(
    await dispatch(send, async () =>
      Response.json({ data: { dm_event_id: '404', dm_conversation_id: a.account + '-999999' } }),
    ),
  ).toBe(1);
});

test('a queued DM keeps its Main profile after a newer version is saved', async () => {
  const a = await agent('500010', 'approval', false);
  const [original] = await sql`
    UPDATE agent_configurations SET config=config || ${sql.json({
      models: {
        defaults: { evaluator: { modelId: 'fixture/eval' }, main: { modelId: 'fixture/main' } },
        overrides: { x_dm: { main: { modelId: 'fixture/private', maxOutputTokens: 4500 } } },
      },
    })}::jsonb
    WHERE agent_id=${a.id} RETURNING id`;
  await poll(a, [msg(a.account, 901, 'A private request')]);
  await sql`INSERT INTO agent_configurations(agent_id, version, config, actor)
    SELECT agent_id, 2, config || ${sql.json({
      models: {
        defaults: {
          evaluator: { modelId: 'fixture/updated' },
          main: { modelId: 'fixture/updated' },
        },
        overrides: {},
      },
    })}::jsonb, actor FROM agent_configurations WHERE id=${original!.id}`;
  const [job] = await claimJobs({ workerId: worker, types: [DM_EVALUATE], limit: 1 });
  expect(job).toBeDefined();
  const call = fixture(undefined, false);
  const requests: string[] = [];
  const testedCall: ModelCall = Object.assign(
    async (request: Parameters<ModelCall>[0]) => {
      requests.push(request.model);
      await request.beforeProviderCall?.(0);
      expect(request.profile?.maxOutputTokens).toBe(4500);
      return call(request);
    },
    {
      quote: async (
        _model: string,
        _signal: AbortSignal,
        options?: Parameters<NonNullable<ModelCall['quote']>>[2],
      ) => {
        expect(options?.profile?.maxOutputTokens).toBe(4500);
        return call.quote!(_model, _signal, options);
      },
    },
  );
  await processDmEvaluation(job!, signal, testedCall);
  await processDmEvaluation(job!, signal, testedCall);
  await completeJob(job!.id, worker, undefined, job);
  expect(requests).toEqual(['fixture/private']);
  const [saved] = await sql`
    SELECT r.configuration_id, r.status, r.result FROM simulation_runs r
    JOIN x_dm_messages m ON m.id=r.id AND m.agent_id=r.agent_id
    WHERE m.agent_id=${a.id} AND m.event_id='901'`;
  expect(saved).toMatchObject({
    configuration_id: original!.id,
    status: 'completed',
    result: {
      modelCalls: [
        {
          configurationId: original!.id,
          channel: 'x_dm',
          stage: 'main',
          generation: 1,
          profile: { modelId: 'fixture/private', maxOutputTokens: 4500 },
        },
      ],
    },
  });
});

test('an unconfirmed DM holds the last budget slot and reconciliation charges the dispatch day', async () => {
  const a = await agent('500007', 'automatic', true);
  await sql`UPDATE agents SET budgets=jsonb_set(budgets,'{dailyOutboundActions}','1') WHERE id=${a.id}`;
  await poll(a, [msg(a.account, 501, 'first')]);
  await evaluate();
  const first = await outbound();
  await dispatch(first, async () => {
    throw Error('uncertain write');
  });
  await poll(a, [msg(a.account, 502, 'second')]);
  await evaluate();
  const waiting = await outbound();
  const network = spyOn(globalThis, 'fetch').mockRejectedValue(
    new Error('unexpected network call'),
  );
  try {
    expect(await processOutboundJob(waiting, signal)).toHaveProperty('deferUntil');
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
  const [prior] = await sql`UPDATE outbound_actions SET dispatched_at=now()-interval '1 day'
    WHERE id=${String(first.payload.outboundId)} RETURNING dispatched_at`;
  await poll(a, [
    {
      ...msg(a.account, 503, replyText('Fixture response'), true),
      created_at: new Date(prior!.dispatched_at.getTime() + 1000).toISOString(),
    },
  ]);
  const [charged] =
    await sql`SELECT period_start::text FROM usage_counters WHERE agent_id=${a.id} AND period='day' AND outbound_actions=1`;
  expect(charged?.period_start).toBe(prior!.dispatched_at.toISOString().slice(0, 10));
  expect(
    await dispatch(waiting, async () =>
      Response.json({ data: { dm_event_id: '504', dm_conversation_id: a.account + '-999999' } }),
    ),
  ).toBe(1);
});

test('automatic dispatch requires the original enablement and disconnect retires private approvals', async () => {
  const a = await agent('500008', 'automatic', true);
  await poll(a, [msg(a.account, 601, 'queued automatically')]);
  await evaluate();
  const waiting = await outbound();
  await saveDmSettings(actor, a.id, a.connection, true, 'approval');
  await saveDmSettings(actor, a.id, a.connection, true, 'automatic');
  expect(
    await dispatch(waiting, async () => {
      throw Error('obsolete automatic reply');
    }),
  ).toBe(0);
  expect(
    (
      await sql`SELECT status FROM outbound_actions WHERE id=${String(waiting.payload.outboundId)}`
    )[0]?.status,
  ).toBe('blocked');
  await saveDmSettings(actor, a.id, a.connection, true, 'approval');
  await poll(a, [msg(a.account, 602, 'needs review')]);
  await evaluate();
  expect(
    (await sql`SELECT id FROM action_intents WHERE agent_id=${a.id} AND review_status='pending'`)
      .length,
  ).toBe(1);
  await disconnectXReplyAccount(actor, a.id, a.connection);
  expect(
    (
      await sql`SELECT review_status FROM action_intents WHERE agent_id=${a.id} AND review_status IS NOT NULL`
    )[0]?.review_status,
  ).toBe('rejected');
  expect(
    (await sql`SELECT enabled_tools FROM agents WHERE id=${a.id}`)[0]?.enabled_tools,
  ).not.toContain(DM_ACTION);
});

test('lookup retries an incomplete sender expansion and retains a long Unicode text DM', async () => {
  const a = await agent('500009', 'disabled', true);
  const event = msg(a.account, 701, '🟦'.repeat(10000));
  const pages: string[] = [];
  await processDmPoll(a.poll, signal, (async (url: URL) => {
    pages.push(url.toString());
    const data = { data: [event], meta: {} };
    return Response.json(
      url.searchParams.has('expansions')
        ? { ...data, errors: [{ title: 'Unavailable user' }] }
        : data,
    );
  }) as typeof fetch);
  expect(pages).toHaveLength(2);
  expect(pages[1]).not.toContain('expansions');
  expect((await sql`SELECT body FROM x_dm_messages WHERE agent_id=${a.id}`)[0]?.body).toBe(
    event.text,
  );
});
