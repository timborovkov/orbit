import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import './shim-server-only';

import { budgetDefaults, BudgetError, budgetViolationMessage } from '@/lib/budgets';
import { closeDb, db } from '@/lib/db';
import {
  authorizeAction,
  type CandidateAction,
  loadPolicyContext,
  reserveRequestQuota,
} from '@/lib/policy/gateway';
import { claimJobs, releaseClaim } from '@/lib/queue/jobs';
import { expireStaleApprovals } from '@/lib/runtime/approval-work';
import { registerChannel } from '@/lib/runtime/channels/registry';
import {
  finalizeExhaustedOutboundJob,
  finalizeOutboundForCancelledJobs,
  processOutboundJob,
  reconcileOutboundJobs,
} from '@/lib/runtime/outbound/process';
import { CHANNEL_OUTBOUND_JOB } from '@/lib/runtime/outbound/types';
import { encryptCredential } from '@/lib/runtime/secrets';
import { persistApprovalTools, persistLifecycle } from '@/lib/server/lifecycle-mutations';
import {
  persistConsentRequirements,
  recordConsent,
  reviewProposedAction,
} from '@/lib/server/policy-mutations';

import { heldMission, inbox, mission } from './session-harness';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
process.env.DATABASE_URL = databaseUrl;
process.env.APP_URL = 'http://localhost:3000';
process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);

const sql = postgres(databaseUrl);
const actor = 'policy@example.com';
const agentIds: string[] = [];
const uncapped = { ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null };

const channel = `fixture${randomUUID().slice(0, 8)}`;
const SEND = `${channel}.send`;
const deliveries: string[] = [];
let unregister = () => undefined as void;
let paused = true;

beforeAll(async () => {
  paused = (await sql`SELECT paused FROM controls WHERE id=1`)[0].paused as boolean;
  unregister = registerChannel({
    id: channel,
    label: 'Fixture',
    actions: [
      {
        type: SEND,
        provider: channel,
        alwaysRequiresApproval: false,
        prepareDelivery: (_tx, outbound) =>
          Promise.resolve({
            recipients: [],
            send: () => {
              deliveries.push(outbound.body);
              return Promise.resolve({ ok: true, id: `delivered-${deliveries.length}`, raw: {} });
            },
          }),
      },
    ],
  });
});

beforeEach(async () => {
  await sql`UPDATE controls SET paused=false WHERE id=1`;
});

afterEach(async () => {
  await sql`UPDATE controls SET paused=${paused} WHERE id=1`;
});

afterAll(async () => {
  unregister();
  for (const id of agentIds) await persistLifecycle(actor, id, 'stopped');
  await sql.end();
  await closeDb();
});

async function seed({
  lifecycle = 'live',
  budgets = uncapped as object,
  tools = [] as string[],
  approve = [] as string[],
} = {}) {
  const id = randomUUID();
  agentIds.push(id);
  await sql`
    INSERT INTO agents(id, name, mission, lifecycle, budgets, enabled_tools, approval_tools)
    VALUES (${id}, 'Policy', 'Fixture', ${lifecycle}, ${sql.json(budgets as typeof uncapped)},
      ${sql.json(tools)}, ${sql.json(approve)})`;
  const [version] = await sql<{ id: string }[]>`
    INSERT INTO agent_configurations(agent_id, version, config, actor)
    SELECT ${id}, 1, config || '{"name":"Policy"}', 'test' FROM templates WHERE id='support' RETURNING id`;
  await sql`INSERT INTO agent_credentials VALUES (${id}, ${encryptCredential(id, 'fixture')})`;
  return { id, configurationId: version.id };
}

/** Ask the gateway as the agent's mission would. */
async function propose(agentId: string, action: Partial<CandidateAction> & { type: string }) {
  const { sessionId, executionToken } = await heldMission(sql, agentId);
  const context = await loadPolicyContext(agentId, actor, { sessionId });
  const result = await authorizeAction(context!, {
    idempotencyKey: randomUUID(),
    executionToken,
    ...action,
  });
  return { ...result, sessionId };
}
const intentOf = async (id: string) => (await sql`SELECT * FROM action_intents WHERE id=${id}`)[0];
const outboundOf = async (intentId: string) =>
  (await sql`SELECT * FROM outbound_actions WHERE intent_id=${intentId}`)[0];

async function deliver(intentId: string) {
  const { job_id: jobId } = await outboundOf(intentId);
  await sql`UPDATE action_intents SET not_before=now() WHERE id=${intentId}`;
  await sql`UPDATE jobs SET available_at=now() - interval '1 second', priority=1000000 WHERE id=${jobId}`;
  for (const job of await claimJobs({
    workerId: 'policy',
    types: [CHANNEL_OUTBOUND_JOB],
    limit: 20,
  }))
    if (job.id === jobId) {
      const result = await processOutboundJob(job, new AbortController().signal);
      if (result?.deferUntil) {
        await releaseClaim(job.id, 'policy');
        continue;
      }
      // The same job a second time, as after a lost acknowledgement.
      await processOutboundJob(job, new AbortController().signal);
    } else await releaseClaim(job.id, 'policy');
}

/** An approved action whose delivery waits in the queue. */
async function queued(agentId: string, draft: string, idempotencyKey: string = randomUUID()) {
  const proposed = await propose(agentId, { type: SEND, payload: { draft }, idempotencyKey });
  await reviewProposedAction(actor, agentId, proposed.intentId, 'approved');
  return proposed.intentId;
}

test('the global pause refuses an action and records why', async () => {
  const agent = await seed({ tools: [SEND] });
  await sql`UPDATE controls SET paused=true WHERE id=1`;
  const refused = await propose(agent.id, { type: SEND, payload: { draft: 'Hello' } });
  expect(refused.decision).toBe('deny');
  expect(refused.reasons.join()).toContain('Global outbound pause');
  expect((await intentOf(refused.intentId)).decision).toBe('deny');
  expect(await sql`SELECT decision FROM policy_decisions WHERE agent_id=${agent.id}`).toHaveLength(
    1,
  );
  expect(await outboundOf(refused.intentId)).toBeUndefined();
});

test('concurrent requests cannot both take the last slot under a request cap', async () => {
  const { id } = await seed({ budgets: { ...uncapped, dailyRequests: 1, monthlyRequests: 1 } });
  const results = await Promise.allSettled([reserveRequestQuota(id), reserveRequestQuota(id)]);
  const denied = results.filter((result) => result.status === 'rejected');
  expect(denied).toHaveLength(1);
  expect(denied[0].reason).toBeInstanceOf(BudgetError);
  expect(denied[0].reason.message).toBe(budgetViolationMessage('daily-requests'));
  const [day] =
    await sql`SELECT requests FROM usage_counters WHERE agent_id=${id} AND period='day'`;
  expect(day.requests).toBe(1);
});

test('spend reservations serialize, settle, and need a price while a spend cap is set', async () => {
  const { id } = await seed({
    budgets: { ...budgetDefaults, dailySpendCents: 1, monthlySpendCents: null },
  });
  await expect(reserveRequestQuota(id)).rejects.toThrow(budgetViolationMessage('unknown-price'));
  const concurrent = await Promise.allSettled([
    reserveRequestQuota(id, 8000),
    reserveRequestQuota(id, 8000),
  ]);
  const admitted = concurrent.find((result) => result.status === 'fulfilled');
  const denied = concurrent.find((result) => result.status === 'rejected');
  expect(denied?.reason.message).toBe(budgetViolationMessage('daily-spend-reservation'));
  await admitted?.value(1000);
  const settle = await reserveRequestQuota(id, 9000);
  await settle(2000);
  expect([
    ...(await sql`SELECT requests, spend_micros::int FROM usage_counters WHERE agent_id=${id}`),
  ]).toEqual([
    { requests: 2, spend_micros: 3000 },
    { requests: 2, spend_micros: 3000 },
  ]);

  // A browser task reserves several calls and gives back what it did not use.
  const multi = await reserveRequestQuota(id, 0, { providerCalls: 11 });
  await multi(0, 1);
  const [day] =
    await sql`SELECT requests FROM usage_counters WHERE agent_id=${id} AND period='day'`;
  expect(day.requests).toBe(3);
  await sql`UPDATE agents SET budgets=${sql.json({ ...uncapped, dailyRequests: 3 })} WHERE id=${id}`;
  await expect(reserveRequestQuota(id, 0)).rejects.toThrow(
    budgetViolationMessage('daily-requests'),
  );
});

test('a stop wins against a model request that waits to reserve its budget', async () => {
  const { id } = await seed();
  const held = await heldMission(sql, id);
  let reserving: Promise<unknown> = Promise.resolve();
  await sql.begin(async (tx) => {
    await tx`SELECT id FROM agents WHERE id=${id} FOR UPDATE`;
    reserving = reserveRequestQuota(id, 0, {
      sessionId: held.sessionId,
      token: held.executionToken,
    }).then(
      () => 'reserved',
      (error: unknown) => error,
    );
    let waiting = false;
    for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
      [{ waiting }] = await sql<{ waiting: boolean }[]>`SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
          AND wait_event_type='Lock' AND query ILIKE '%from "agents"%for update') AS waiting`;
      if (!waiting) await Bun.sleep(10);
    }
    expect(waiting).toBe(true);
    await tx`UPDATE agents SET lifecycle='stopped' WHERE id=${id}`;
  });
  expect(await reserving).toMatchObject({ kind: 'cancelled' });
  expect(await sql`SELECT requests FROM usage_counters WHERE agent_id=${id}`).toHaveLength(0);
});

test('consent and administrator review are independent requirements', async () => {
  const { id } = await seed({ lifecycle: 'shadow' });
  const introduce = () =>
    propose(id, { type: 'introduce', recipients: ['fixture-a', 'fixture-b'] });
  const consent = (
    recipient: string,
    granted: boolean,
    scope: 'introduce' | 'escalate' = 'introduce',
  ) =>
    recordConsent({ actor, agentId: id, recipient, granted, scope, evidence: 'Fixture reference' });

  await consent('fixture-a', true);
  await consent('fixture-b', true, 'escalate');
  expect((await introduce()).decision).toBe('deny');
  await persistConsentRequirements(actor, id, ['escalate']);
  expect((await introduce()).decision).toBe('suppressed');
  // A revocation counts even where consent is not required.
  await consent('fixture-b', false);
  const revoked = await introduce();
  expect(revoked.decision).toBe('deny');
  expect(revoked.reasons.join()).toContain('revoked consent');

  await consent('fixture-b', true);
  await persistConsentRequirements(actor, id, ['introduce', 'escalate']);
  const unreviewed = await introduce();
  expect(unreviewed.decision).toBe('suppressed');
  expect((await intentOf(unreviewed.intentId)).review_status).toBeNull();

  await persistApprovalTools(actor, id, 1, {
    approvalTools: ['introduce'],
    approvalExpiresAfterHours: null,
    approvalSpendCents: null,
  });
  const proposed = await introduce();
  expect(proposed.decision).toBe('needs-approval');
  await consent('fixture-b', false);
  expect(await reviewProposedAction(actor, id, proposed.intentId, 'approved')).toMatchObject({
    error: expect.stringContaining('consent'),
  });
  await consent('fixture-b', true);
  expect(await reviewProposedAction(actor, id, proposed.intentId, 'approved')).toMatchObject({
    message: expect.stringContaining('approved'),
  });
  const intent = await intentOf(proposed.intentId);
  expect(intent).toMatchObject({ review_status: 'approved', decision: 'suppressed' });

  // Asking for the approved action again is checked against the consent of today.
  await consent('fixture-b', false);
  const again = { idempotencyKey: intent.idempotency_key as string };
  expect(
    await propose(id, {
      type: 'introduce',
      recipients: ['fixture-a', 'fixture-b'],
      ...again,
    }),
  ).toMatchObject({ decision: 'deny', intentId: proposed.intentId });
  const decisions = await sql`SELECT decision, actor FROM policy_decisions
    WHERE intent_id=${proposed.intentId} ORDER BY created_at`;
  expect(decisions.map(({ decision }) => decision)).toEqual([
    'needs-approval',
    'deny',
    'suppressed',
    'deny',
  ]);
  expect(decisions.every((row) => row.actor === actor)).toBe(true);

  const escalate = () => propose(id, { type: 'escalate', recipients: ['fixture-a'] });
  await persistConsentRequirements(actor, id, ['escalate']);
  expect(await escalate()).toMatchObject({
    decision: 'deny',
    reasons: [expect.stringContaining('consent is required')],
  });
  await persistConsentRequirements(actor, id, []);
  expect((await escalate()).decision).toBe('suppressed');
});

test('saved approval rules make a new version and apply to the next proposal', async () => {
  const { id } = await seed({ tools: [SEND] });
  expect((await propose(id, { type: SEND, payload: { draft: 'One' } })).decision).toBe('allow');
  expect(
    await persistApprovalTools(actor, id, 1, {
      approvalTools: [SEND],
      approvalExpiresAfterHours: 2,
      approvalSpendCents: null,
    }),
  ).toEqual({ message: 'Approval requirements saved.' });
  const versions = await sql`
    SELECT approval_settings FROM agent_configurations WHERE agent_id=${id} ORDER BY version`;
  expect(versions.map((version) => version.approval_settings.approvalTools)).toEqual([[], [SEND]]);
  const proposed = await propose(id, { type: SEND, payload: { draft: 'Two' } });
  expect(proposed.decision).toBe('needs-approval');
  expect((await intentOf(proposed.intentId)).review_expires_at).toBeInstanceOf(Date);
  expect(await outboundOf(proposed.intentId)).toBeUndefined();
});

test('a no and an expired approval both send nothing and reach the agent', async () => {
  const { id } = await seed({ tools: [SEND], approve: [SEND] });
  const refused = await propose(id, { type: SEND, payload: { draft: 'No' } });
  await reviewProposedAction(actor, id, refused.intentId, 'rejected', { note: 'Too pushy' });
  expect(await inbox(sql, refused.sessionId, 'action.rejected')).toMatchObject([
    { source: 'orbit', body: expect.stringContaining('Note: Too pushy') },
  ]);

  const stale = await propose(id, { type: SEND, payload: { draft: 'Late' } });
  const late = await propose(id, { type: SEND, payload: { draft: 'Later' } });
  await sql`UPDATE action_intents SET review_expires_at=now() - interval '1 minute'
    WHERE id IN ${sql([stale.intentId, late.intentId])}`;
  // An approval that arrives too late does not count.
  expect(await reviewProposedAction(actor, id, late.intentId, 'approved')).toEqual({
    error: 'This proposal expired and was rejected.',
  });
  await expireStaleApprovals();
  for (const { intentId } of [stale, late]) {
    expect(await intentOf(intentId)).toMatchObject({
      review_status: 'rejected',
      review_note: 'expired',
      reviewed_by: 'system:approval-expiry',
    });
    expect(await outboundOf(intentId)).toBeUndefined();
    expect(await sql`SELECT id FROM audit WHERE action LIKE ${`%${intentId}%`}`).toHaveLength(1);
  }
  expect(await inbox(sql, refused.sessionId, 'action.rejected')).toHaveLength(3);
  expect(deliveries).toEqual([]);
});

test('an approval that cannot be queued is undone as a whole and can be repeated', async () => {
  const { id } = await seed({ tools: [SEND], approve: [SEND] });
  const { intentId, sessionId } = await propose(id, { type: SEND, payload: { draft: 'Once' } });
  await sql`ALTER TABLE outbound_actions ADD CONSTRAINT policy_test_refuse
    CHECK (action_type NOT LIKE 'fixture%') NOT VALID`;
  try {
    await expect(reviewProposedAction(actor, id, intentId, 'approved')).rejects.toThrow();
  } finally {
    await sql`ALTER TABLE outbound_actions DROP CONSTRAINT policy_test_refuse`;
  }
  expect((await intentOf(intentId)).review_status).toBe('pending');
  expect(await inbox(sql, sessionId, 'action.approved')).toHaveLength(0);
  expect(await sql`SELECT id FROM audit WHERE action LIKE ${`%${intentId}%`}`).toHaveLength(0);
  expect(await reviewProposedAction(actor, id, intentId, 'approved')).toHaveProperty('message');
  expect((await outboundOf(intentId)).status).toBe('queued');
});

test('an approval that a run asked for still works: delivered once, reported to the mission', async () => {
  const agent = await seed({ tools: [SEND], approve: [SEND] });
  const [run] = await sql<{ id: string }[]>`
    INSERT INTO simulation_runs(agent_id, configuration_id, origin, input, status, result, actor, expires_at)
    VALUES (${agent.id}, ${agent.configurationId}, 'email', 'Fixture', 'interrupted',
      '{"steps":[],"actions":[],"error":null}', 'system', now()) RETURNING id`;
  const pending = async (draft: string) => {
    const [intent] = await sql<{ id: string }[]>`
      INSERT INTO action_intents(agent_id, run_id, action_type, payload, idempotency_key, decision, review_status)
      VALUES (${agent.id}, ${run.id}, ${SEND}, ${sql.json({ draft })}, ${randomUUID()},
        'needs-approval', 'pending') RETURNING id`;
    return intent.id;
  };
  const approved = await pending('From a run');
  const refused = await pending('Not this one');
  const sent = deliveries.length;
  await reviewProposedAction(actor, agent.id, refused, 'rejected');
  await reviewProposedAction(actor, agent.id, approved, 'approved');
  expect(await reviewProposedAction(actor, agent.id, approved, 'approved')).toHaveProperty('error');
  await deliver(approved);
  expect(deliveries.slice(sent)).toEqual(['From a run']);
  expect((await outboundOf(approved)).status).toBe('sent');
  const news = await inbox(sql, await mission(agent.id));
  expect(news.map(({ type }) => type).toSorted()).toEqual([
    'action.approved',
    'action.rejected',
    'action.sent',
  ]);
  expect(news.find(({ type }) => type === 'action.rejected')?.body).toContain(refused);
});

test('the agent learns that a delivery was cancelled or given up', async () => {
  const agent = await seed({ tools: [SEND], approve: [SEND] });
  const queued = async (draft: string) => {
    const { intentId, sessionId } = await propose(agent.id, { type: SEND, payload: { draft } });
    await reviewProposedAction(actor, agent.id, intentId, 'approved');
    return { sessionId, intentId, jobId: (await outboundOf(intentId)).job_id as string };
  };
  const [stopped, cancelled, dead] = [
    await queued('Stopped'),
    await queued('Cancelled'),
    await queued('Dead'),
  ];
  const news = async (intentId: string) =>
    (await inbox(sql, stopped.sessionId, 'action.not_sent')).filter(({ body }) =>
      body.includes(intentId),
    );

  // A stop closes the deliveries whose jobs it cancelled.
  await sql`UPDATE jobs SET status='cancelled' WHERE id=${stopped.jobId}`;
  await db().transaction((tx) =>
    finalizeOutboundForCancelledJobs(tx, [stopped.jobId], 'The agent was stopped.'),
  );
  expect(await news(stopped.intentId)).toMatchObject([
    { source: 'orbit', body: expect.stringContaining('Not delivered. The agent was stopped.') },
  ]);

  // What was missed at the time is closed by the regular check, and told once.
  await sql`UPDATE jobs SET status='cancelled' WHERE id=${cancelled.jobId}`;
  await sql`UPDATE jobs SET status='dead' WHERE id=${dead.jobId}`;
  await reconcileOutboundJobs();
  await reconcileOutboundJobs();
  expect((await outboundOf(cancelled.intentId)).status).toBe('blocked');
  expect((await outboundOf(dead.intentId)).status).toBe('failed');
  for (const { intentId } of [stopped, cancelled, dead])
    expect(await news(intentId)).toHaveLength(1);
});

test('a delivery waits out a pause and is checked again when the agent resumes', async () => {
  const agent = await seed({
    tools: [SEND],
    approve: [SEND],
    budgets: { ...uncapped, dailyOutboundActions: 1 },
  });
  const [first, second] = [await queued(agent.id, 'First'), await queued(agent.id, 'Second')];
  const before = deliveries.length;
  await persistLifecycle(actor, agent.id, 'paused');
  for (const intentId of [first, second]) {
    await deliver(intentId);
    expect(await outboundOf(intentId)).toMatchObject({
      status: 'queued',
      reason: expect.stringContaining('resumed'),
    });
  }
  expect(deliveries).toHaveLength(before);
  await sql`UPDATE agents SET lifecycle='live' WHERE id=${agent.id}`;
  await deliver(first);
  await deliver(second);
  expect(deliveries.slice(before)).toEqual(['First']);
  expect((await outboundOf(first)).status).toBe('sent');
  expect(await outboundOf(second)).toMatchObject({
    status: 'blocked',
    reason: expect.stringContaining('outbound-action cap'),
  });
});

test('a blocked target is free again only when no earlier attempt can have arrived', async () => {
  const agent = await seed({ tools: [SEND], approve: [SEND] });
  for (const attempts of [0, 1]) {
    const key = randomUUID();
    const first = await queued(agent.id, 'Hello', key);
    await sql`UPDATE jobs SET attempts=${attempts}
      WHERE id=${(await outboundOf(first)).job_id as string}`;
    await persistLifecycle(actor, agent.id, 'stopped');
    expect((await outboundOf(first)).status).toBe('blocked');
    await sql`UPDATE agents SET lifecycle='live' WHERE id=${agent.id}`;
    const again = await propose(agent.id, {
      type: SEND,
      payload: { draft: 'Again' },
      idempotencyKey: key,
    });
    expect(again.intentId === first).toBe(attempts > 0);
    if (!attempts) expect(again.decision).toBe('needs-approval');
  }
});

test('closing a delivery takes the agent before the delivery, as dispatch does', async () => {
  const agent = await seed({ tools: [SEND], approve: [SEND] });
  for (const status of ['dead', 'cancelled'] as const) {
    const intentId = await queued(agent.id, 'Hello');
    const { id: outboundId, job_id: jobId } = await outboundOf(intentId);
    await sql`UPDATE jobs SET status=${status} WHERE id=${jobId}`;
    for (const close of [
      () => finalizeExhaustedOutboundJob({ outboundId }, 'Gone'),
      reconcileOutboundJobs,
    ]) {
      if (status === 'cancelled' && close !== reconcileOutboundJobs) continue;
      await sql`UPDATE outbound_actions SET status='queued' WHERE id=${outboundId}`;
      let closing: Promise<unknown> = Promise.resolve();
      await sql.begin(async (tx) => {
        await tx`SELECT id FROM agents WHERE id=${agent.id} FOR UPDATE`;
        closing = close();
        let waiting = false;
        for (let attempt = 0; attempt < 200 && !waiting; attempt++) {
          [{ waiting }] = await sql<{ waiting: boolean }[]>`SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
              AND wait_event_type='Lock' AND query ILIKE '%agents%for update%') AS waiting`;
          if (!waiting) await Bun.sleep(10);
        }
        expect(waiting).toBe(true);
        // Fails at once if the closer already holds the delivery.
        await tx`SELECT id FROM outbound_actions WHERE id=${outboundId} FOR UPDATE NOWAIT`;
      });
      await closing;
      expect((await outboundOf(intentId)).status).not.toBe('queued');
    }
  }
});
