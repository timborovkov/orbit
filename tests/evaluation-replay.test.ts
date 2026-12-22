import { afterAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { budgetDefaults } from '@/lib/budgets';
import { closeDb, db } from '@/lib/db';
import { cancelWorkForLifecycle } from '@/lib/lifecycle-work';
import { authorizeAction, loadPolicyContext } from '@/lib/policy/gateway';
import { authorizeOutboundDispatch } from '@/lib/policy/outbound';
import { activeConfigurationId } from '@/lib/runtime/active-configuration';
import { emailKnowledgeQuery } from '@/lib/runtime/email/input';
import { saveEvaluationCase, startEvaluationComparison } from '@/lib/runtime/evaluation';
import { processSimulationRunForOrigin } from '@/lib/runtime/execute';
import { knowledgeEmbeddingModelId } from '@/lib/runtime/knowledge/embed';
import { CHANNEL_OUTBOUND_JOB } from '@/lib/runtime/outbound/types';
import { encryptCredential } from '@/lib/runtime/secrets';
import { draftAnswerFromResult, type ModelCall } from '@/lib/runtime/simulation';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { X_PROVIDER } from '@/lib/runtime/x/types';
import { DEMO_SARAH_EMAIL_CASE_INPUT } from '@/lib/seed/modules/evaluations';
import { recordConsent } from '@/lib/server/policy-mutations';
import { changeRef } from '@/lib/server/version-refs';
import { persistConfigurationSection } from '@/lib/server/workspace-mutations';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
const sql = postgres(databaseUrl);
const ids: string[] = [];
const admin = 'admin@example.com';
const uncapped = { ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null };

process.env.DATABASE_URL = databaseUrl;
process.env.AUTH_DISABLED = 'false';
process.env.ORBIT_ADMIN_EMAIL = admin;
process.env.ORBIT_ADMIN_PASSWORD = 'test-only-password-123456';
process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
afterAll(async () => {
  for (const id of ids) {
    await sql`DELETE FROM evaluation_comparisons WHERE agent_id=${id}`;
    await sql`DELETE FROM evaluation_cases WHERE agent_id=${id}`;
    await sql`DELETE FROM email_messages WHERE agent_id=${id}`;
    await sql`DELETE FROM email_threads WHERE agent_id=${id}`;
    await sql`DELETE FROM recipient_consents WHERE agent_id=${id}`;
    await sql`DELETE FROM policy_decisions WHERE agent_id=${id}`;
    await sql`DELETE FROM action_intents WHERE agent_id=${id}`;
    await sql`DELETE FROM usage_counters WHERE agent_id=${id}`;
    await sql`DELETE FROM source_events WHERE agent_id=${id}`;
    await sql`DELETE FROM simulation_runs WHERE agent_id=${id}`;
    await sql`DELETE FROM jobs WHERE payload->>'agentId'=${id}`;
    await sql`DELETE FROM agent_credentials WHERE agent_id=${id}`;
    await sql`DELETE FROM agent_configurations WHERE agent_id=${id}`;
    await sql`DELETE FROM agents WHERE id=${id}`;
  }
  await closeDb();
  await sql.end();
});

function fixtureInference(): (key: string) => ModelCall {
  return () => async () => ({
    decision: {
      relevant: true,
      priority: 0.7,
      reason: 'fixture',
      actions: [{ type: 'reply', reason: 'Fixture reply', draft: 'Draft reply' }],
    },
    inputTokens: 3,
    outputTokens: 5,
    costMicros: 0,
  });
}

async function seedAgent() {
  const id = randomUUID();
  ids.push(id);
  await sql`
    INSERT INTO agents(id, name, mission, lifecycle, budgets, enabled_tools)
    VALUES (
      ${id},
      'Eval Agent',
      'Compare configurations',
      'shadow',
      ${sql.json(uncapped)},
      ${sql.json([])}
    )
  `;
  const [v1] = await sql`
    INSERT INTO agent_configurations(agent_id, version, config, actor)
    VALUES (
      ${id},
      1,
      ${sql.json({
        name: 'Eval Agent',
        role: 'Sales',
        personality: 'Direct',
        mission: 'Compare configurations',
        instructions: 'Be concise',
        engagementCriteria: 'B2B leads',
        mainModel: 'fixture/main',
        evaluatorModel: 'fixture/eval',
      })},
      ${admin}
    )
    RETURNING id, version
  `;
  const [v2] = await sql`
    INSERT INTO agent_configurations(agent_id, version, config, actor)
    VALUES (
      ${id},
      2,
      ${sql.json({
        name: 'Eval Agent',
        role: 'Sales',
        personality: 'Warmer',
        mission: 'Compare configurations',
        instructions: 'Be helpful',
        engagementCriteria: 'B2B leads',
        mainModel: 'fixture/main',
        evaluatorModel: 'fixture/eval',
      })},
      ${admin}
    )
    RETURNING id, version
  `;
  await sql`INSERT INTO agent_credentials VALUES (${id}, ${encryptCredential(id, 'secret-eval')})`;
  await sql`UPDATE controls SET paused=false WHERE id=1`;
  return { id, v1, v2 };
}

test('replay runs cannot dispatch an external write through the policy gateway', async () => {
  const { id, v1 } = await seedAgent();
  const [run] = await sql`
    INSERT INTO simulation_runs(
      agent_id, configuration_id, origin, input, status, result, actor, expires_at, execution_token
    )
    VALUES (
      ${id},
      ${v1.id},
      'replay',
      'fixture',
      'running',
      ${sql.json({ steps: [], actions: [], error: null })},
      ${admin},
      now() + interval '10 minutes',
      ${randomUUID()}
    )
    RETURNING id, execution_token
  `;

  const ctx = await loadPolicyContext(id, admin, run.id);
  expect(ctx?.executionContext).toBe('replay');

  const decision = await authorizeAction(ctx!, {
    type: 'reply',
    idempotencyKey: `replay-dispatch-${run.id}`,
    executionToken: run.execution_token,
    payload: { draft: 'Would send externally' },
  });
  expect(decision.decision).toBe('suppressed');
  expect(decision.reasons.join(' ')).toContain('Replay');

  // Structural outbound gate used by future adapters.
  expect(
    authorizeOutboundDispatch({
      executionContext: 'replay',
      lifecycle: 'live',
      adapterAvailable: true,
    }).allowed,
  ).toBe(false);

  const [intent] = await sql`
    SELECT decision FROM action_intents WHERE run_id=${run.id} ORDER BY created_at DESC LIMIT 1
  `;
  expect(intent.decision).toBe('suppressed');
});

test('X discovery evaluation cases preserve the author binding for suppressed replay', async () => {
  const { id, v1 } = await seedAgent();
  await sql`UPDATE agent_configurations SET config=config || ${sql.json({
    models: {
      defaults: {
        evaluator: { modelId: 'fixture/default-eval' },
        main: { modelId: 'fixture/main' },
      },
      overrides: {
        x: { evaluator: { modelId: 'fixture/cheap' } },
        email: { evaluator: { modelId: 'fixture/strong' } },
      },
    },
  })}::jsonb WHERE id=${v1.id}`;
  await sql`UPDATE agents SET enabled_tools=${sql.json([X_REPLY_ACTION])} WHERE id=${id}`;
  const input = 'X post 1001 by @ops_lead: Looking for a work-history product.';
  const [sourceRun] = await sql`
    INSERT INTO simulation_runs(
      agent_id, configuration_id, origin, channel, input, status, result, actor, expires_at, recipients
    )
    VALUES (
      ${id},
      ${v1.id},
      'discovery',
      ${X_PROVIDER},
      ${input},
      'completed',
      ${sql.json({ steps: [], actions: [], error: null })},
      ${admin},
      now() + interval '1 hour',
      ${sql.json([])}
    )
    RETURNING id
  `;
  await sql`
    INSERT INTO source_events(
      agent_id, provider, provider_event_id, payload, text, author_id, author_username, run_id
    )
    VALUES (
      ${id},
      ${X_PROVIDER},
      '1001',
      ${sql.json({ id: '1001' })},
      ${input},
      '12001',
      'ops_lead',
      ${sourceRun.id}
    )
  `;
  await recordConsent({
    actor: admin,
    agentId: id,
    recipient: 'x:12001',
    scope: X_REPLY_ACTION,
    evidence: 'The fixture author invited a reply on the source post.',
    granted: true,
  });

  const saved = await saveEvaluationCase({
    actor: admin,
    agentId: id,
    title: 'X discovery reply',
    source: { runId: sourceRun.id },
  });
  expect('caseId' in saved).toBe(true);
  if (!('caseId' in saved)) return;

  const [savedCase] =
    await sql`SELECT events, source_channel FROM evaluation_cases WHERE id=${saved.caseId}`;
  expect(savedCase).toEqual({
    source_channel: X_PROVIDER,
    events: [
      { source: 'external', type: `${X_PROVIDER}.event`, body: `With: x:12001\n\n${input}` },
    ],
  });

  const [replay] = await sql`
    INSERT INTO simulation_runs(
      agent_id, configuration_id, origin, channel, input, status, result, actor, expires_at, recipients
    )
    VALUES (
      ${id},
      ${v1.id},
      'replay',
      ${X_PROVIDER},
      ${input},
      'queued',
      ${sql.json({ steps: [], actions: [], error: null })},
      ${admin},
      now() + interval '1 hour',
      ${sql.json(['x:12001'])}
    )
    RETURNING id
  `;
  const xReplyInference: ModelCall = Object.assign<ModelCall, Pick<ModelCall, 'quote'>>(
    async ({ stage }) => ({
      decision: {
        relevant: true,
        priority: 0.9,
        reason: 'fixture',
        actions: [
          {
            type: X_REPLY_ACTION,
            reason: 'Answer the discovery post',
            draft: stage === 'main' ? 'Happy to walk through Acme Worklog.' : null,
          },
        ],
      },
      inputTokens: 3,
      outputTokens: 5,
      costMicros: 0,
    }),
    {
      quote: async () => ({
        upperBoundMicros: 1,
        endpoint: 'fixture',
        maxPrice: { prompt: 0, completion: 0, request: 0 },
      }),
    },
  );
  const priorKey = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'eval-x-fixture';
  try {
    await processSimulationRunForOrigin(
      replay.id,
      'replay',
      () => xReplyInference,
      undefined,
      undefined,
      { channel: X_PROVIDER, recallQuery: input },
    );
  } finally {
    if (priorKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = priorKey;
  }

  const [called] = await sql`SELECT result FROM simulation_runs WHERE id=${replay.id}`;
  expect(called?.result.modelCalls).toMatchObject([
    {
      channel: 'x',
      stage: 'evaluator',
      profile: { modelId: 'fixture/cheap', maxOutputTokens: 3000 },
    },
    { channel: 'x', stage: 'main', profile: { modelId: 'fixture/main', maxOutputTokens: 3000 } },
  ]);
  const intents = await sql`
    SELECT action_type, recipients, decision, reasons
    FROM action_intents
    WHERE run_id=${replay.id}
    ORDER BY created_at
  `;
  expect(intents).toHaveLength(1);
  expect(intents[0]).toMatchObject({
    action_type: X_REPLY_ACTION,
    recipients: ['x:12001'],
    decision: 'suppressed',
  });
  expect(String(intents[0]?.reasons ?? '')).toContain('Replay');
  expect(String(intents[0]?.reasons ?? '')).not.toContain('one author');
});

test('X evaluation replay without x.reply keeps the legacy discovery action vocabulary', async () => {
  const { id, v1 } = await seedAgent();
  const input = 'X post 1002 by @ops_lead: Anyone still bookmarking useful threads?';
  const [replay] = await sql`
    INSERT INTO simulation_runs(
      agent_id, configuration_id, origin, channel, input, status, result, actor, expires_at, recipients
    )
    VALUES (
      ${id},
      ${v1.id},
      'replay',
      ${X_PROVIDER},
      ${input},
      'queued',
      ${sql.json({ steps: [], actions: [], error: null })},
      ${admin},
      now() + interval '1 hour',
      ${sql.json([])}
    )
    RETURNING id
  `;
  const legacyInference: ModelCall = Object.assign<ModelCall, Pick<ModelCall, 'quote'>>(
    async ({ stage }) => ({
      decision: {
        relevant: true,
        priority: 0.6,
        reason: 'Useful thread without a reply invite',
        actions: [
          {
            type: 'like',
            reason: 'Acknowledge the post',
            draft: null,
          },
          {
            type: 'repost',
            reason: 'Share with the network',
            draft: null,
          },
          {
            type: 'reply',
            reason: 'Offer a short note',
            draft: stage === 'main' ? 'Happy to compare notes.' : null,
          },
        ],
      },
      inputTokens: 3,
      outputTokens: 5,
      costMicros: 0,
    }),
    {
      quote: async () => ({
        upperBoundMicros: 1,
        endpoint: 'fixture',
        maxPrice: { prompt: 0, completion: 0, request: 0 },
      }),
    },
  );
  const priorKey = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'eval-x-legacy';
  try {
    await processSimulationRunForOrigin(
      replay.id,
      'replay',
      () => legacyInference,
      undefined,
      undefined,
      { channel: X_PROVIDER, recallQuery: input },
    );
  } finally {
    if (priorKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = priorKey;
  }

  const [run] = await sql`SELECT status, result FROM simulation_runs WHERE id=${replay.id}`;
  expect(run?.status).toBe('completed');
  expect(run?.result?.error).toBeNull();
  const types = (run?.result?.actions ?? []).map(
    (action: { type: string }) => action.type,
  ) as string[];
  expect(types).toEqual(expect.arrayContaining(['like', 'repost', 'reply']));
  expect(types).not.toContain(X_REPLY_ACTION);
});

test('demo Sarah email case seed is a structured drafting snapshot', () => {
  // knowledge.search replay parses case input as JSON; plain text would throw before inference.
  expect(emailKnowledgeQuery(DEMO_SARAH_EMAIL_CASE_INPUT)).toContain('invoices');
});

test('email case saves the structured message with the results its draft had', async () => {
  const { id, v1 } = await seedAgent();
  const threadId = randomUUID();
  await sql`
    INSERT INTO email_threads(id, agent_id, provisional)
    VALUES (${threadId}, ${id}, false)
  `;
  const [message] = await sql`
    INSERT INTO email_messages(
      agent_id, resend_email_id, event, sender, subject, received_at, thread_id, body
    )
    VALUES (
      ${id},
      ${`resend-${randomUUID()}`},
      ${sql.json({})},
      ${'lead@example.com'},
      ${'Pricing'},
      now(),
      ${threadId},
      ${'Can you send pricing?'}
    )
    RETURNING id
  `;

  const fixture = {
    tool: 'treg.people.search',
    inputHash: 'snapshot',
    output: { untrustedResult: 'saved evidence' },
  };
  const [draftRun] = await sql`INSERT INTO simulation_runs
    (agent_id,configuration_id,origin,status,input,actor,expires_at,result,tool_flow,introduction_work)
    VALUES (${id},${v1.id},'email','completed','email draft',${admin},now(),${sql.json({ steps: [], actions: [], toolFixtures: [fixture] })},'replies',true) RETURNING id`;
  await sql`update email_messages set run_id=${draftRun.id} where id=${message.id}`;

  const saved = await saveEvaluationCase({
    actor: admin,
    agentId: id,
    title: 'Inbound lead mail',
    source: { emailMessageId: message.id },
  });
  expect('caseId' in saved).toBe(true);
  if (!('caseId' in saved)) return;

  const [caseRow] = await sql`SELECT * FROM evaluation_cases WHERE id=${saved.caseId}`;
  expect(caseRow).toMatchObject({
    source_run_id: draftRun.id,
    tool_fixtures: [fixture],
  });
  const snapshot = JSON.parse(caseRow.events[0].body as string) as {
    currentMessage: { subject: string; body: string; sender: string };
  };
  expect(snapshot.currentMessage).toEqual({
    subject: 'Pricing',
    body: 'Can you send pricing?',
    sender: 'lead@example.com',
  });
});

test('email case save bounds a long message', async () => {
  const { id } = await seedAgent();
  const threadId = randomUUID();
  const longBody = `${'Please review. '.repeat(1200)}End.`;
  expect(longBody.length).toBeGreaterThan(16_000);
  await sql`
    INSERT INTO email_threads(id, agent_id, provisional)
    VALUES (${threadId}, ${id}, false)
  `;
  const [message] = await sql`
    INSERT INTO email_messages(
      agent_id, resend_email_id, event, sender, subject, received_at, thread_id, body
    )
    VALUES (
      ${id},
      ${`resend-${randomUUID()}`},
      ${sql.json({})},
      ${'lead@example.com'},
      ${'Long thread'},
      now(),
      ${threadId},
      ${longBody}
    )
    RETURNING id
  `;

  const saved = await saveEvaluationCase({
    actor: admin,
    agentId: id,
    title: 'Long inbound',
    source: { emailMessageId: message.id },
  });
  expect('caseId' in saved).toBe(true);
  if (!('caseId' in saved)) return;
  const [caseRow] = await sql`SELECT events FROM evaluation_cases WHERE id=${saved.caseId}`;
  const snapshot = JSON.parse(caseRow.events[0].body as string) as {
    currentMessage: { body: string };
  };
  expect(snapshot.currentMessage.body?.length).toBeLessThanOrEqual(8_000);
  expect(snapshot.currentMessage.body).toContain('Please review.');
});

test('tag moves preserve reviewed eval IDs and pinned runtime configuration across saves', async () => {
  const { id, v1, v2 } = await seedAgent();
  const other = await seedAgent();
  const change = (
    op: Parameters<typeof changeRef>[2],
    target: string,
    expected: string | null = null,
  ) => changeRef(admin, id, op, target, expected, 'baseline');
  expect(await change('create', other.v1.id)).toBe('Version unavailable.');
  expect(await change('create', v1.id)).toBeNull();
  expect(await change('create', v2.id)).toBe('This tag already exists.');
  expect(await change('pin', v1.id)).toBeNull();
  const moves = await Promise.all([change('move', v2.id, v1.id), change('move', v2.id, v1.id)]);
  expect(moves.filter((value) => value === null)).toHaveLength(1);
  const saved = await saveEvaluationCase({
    actor: admin,
    agentId: id,
    title: 'Pinned eval',
    source: { text: 'Hello' },
  });
  if (!('caseId' in saved)) throw new Error(saved.error);
  const comparison = await startEvaluationComparison({
    actor: admin,
    agentId: id,
    caseId: saved.caseId,
    leftConfigurationId: v1.id,
    rightConfigurationId: v2.id,
    leftTag: 'baseline',
  });
  if (!('comparisonId' in comparison)) throw new Error(comparison.error);
  expect(await change('remove', v2.id, v2.id)).toBeNull();
  const [record] =
    await sql`select left_tag, left_configuration_id from evaluation_comparisons where id = ${comparison.comparisonId}`;
  expect(record.left_tag).toBe('baseline');
  expect(record.left_configuration_id).toBe(v1.id);
  expect(
    await persistConfigurationSection(admin, id, 2, 'brief', { mission: 'Revised mission' }),
  ).toEqual({ version: 3 });
  const active = () => activeConfigurationId(db(), id);
  expect(await active()).toBe(v1.id);
  expect(await change('follow', v2.id, v1.id)).toContain('Selection changed');
  const [v3] = await sql`select id from agent_configurations where agent_id=${id} and version=3`;
  expect(await change('follow', v3.id, v1.id)).toBeNull();
  expect(await active()).toBe(v3.id);
});

test('pin and follow latest reschedule publication only when the interval changes', async () => {
  const { id, v1, v2 } = await seedAgent();
  await sql`insert into x_reply_credentials(agent_id,user_id,username,encrypted_token) values(${id},${id},'fixture','unused')`;
  for (const [version, hours] of [
    [v1, 168],
    [v2, 6],
  ] as const) {
    await sql`update agent_configurations set config=config || ${sql.json({ routines: { 'x.publication': { enabled: true, intervalHours: hours } } })}::jsonb where id=${version.id}`;
  }
  const due = async () =>
    (
      await sql`select id, extract(epoch from available_at-now())/3600 as hours from jobs where payload->>'agentId'=${id} and type='x.publication.opportunity' and status='pending'`
    )[0];
  expect(await changeRef(admin, id, 'pin', v2.id, null, '')).toBeNull();
  const original = await due();
  expect(Number(original.hours)).toBeCloseTo(6, 1);
  expect(await changeRef(admin, id, 'follow', v2.id, v2.id, '')).toBeNull();
  expect((await due()).id).toBe(original.id);
  expect(await changeRef(admin, id, 'pin', v1.id, null, '')).toBeNull();
  expect(Number((await due()).hours)).toBeCloseTo(168, 1);
  expect(await changeRef(admin, id, 'follow', v2.id, v1.id, '')).toBeNull();
  expect(Number((await due()).hours)).toBeCloseTo(6, 1);
});
