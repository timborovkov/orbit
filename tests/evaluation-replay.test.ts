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
import {
  EVALUATION_REPLAY_JOB,
  finalizeCancelledEvaluationComparisons,
  finalizeExhaustedEvaluationReplayJob,
  processEvaluationReplayJob,
  reconcileDeadEvaluationReplayJobs,
  saveEvaluationCase,
  startEvaluationComparison,
} from '@/lib/runtime/evaluation';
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
import { persistConfiguration } from '@/lib/server/workspace-mutations';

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

test('replay comparison uses identical input against both configuration versions', async () => {
  const { id, v1, v2 } = await seedAgent();
  const input = 'Need a CRM that keeps follow-ups personal.';
  const saved = await saveEvaluationCase({
    actor: admin,
    agentId: id,
    title: 'Lead post',
    sourceKind: 'playground',
    caseInput: input,
    recipients: ['recipient-1'],
  });
  expect('caseId' in saved).toBe(true);
  if (!('caseId' in saved)) return;

  const started = await startEvaluationComparison({
    actor: admin,
    agentId: id,
    caseId: saved.caseId,
    leftConfigurationId: v1.id,
    rightConfigurationId: v2.id,
  });
  expect('comparisonId' in started).toBe(true);
  if (!('comparisonId' in started)) return;

  await processEvaluationReplayJob(
    { comparisonId: started.comparisonId, agentId: id, actor: admin },
    fixtureInference(),
  );

  const [comparison] = await sql`
    SELECT * FROM evaluation_comparisons WHERE id=${started.comparisonId}
  `;
  expect(comparison.status).toBe('completed');
  expect(comparison.left_run_id).toBeTruthy();
  expect(comparison.right_run_id).toBeTruthy();

  const runs = await sql`
    SELECT id, input, origin, configuration_id, status, result, recipients
    FROM simulation_runs
    WHERE id IN (${comparison.left_run_id}, ${comparison.right_run_id})
    ORDER BY configuration_id
  `;
  expect(runs).toHaveLength(2);
  expect(new Set(runs.map((run) => run.input))).toEqual(new Set([input]));
  expect(runs.every((run) => run.origin === 'replay')).toBe(true);
  expect(runs.every((run) => run.status === 'completed')).toBe(true);
  expect(new Set(runs.map((run) => run.configuration_id))).toEqual(new Set([v1.id, v2.id]));
  expect(runs.every((run) => JSON.stringify(run.recipients).includes('recipient-1'))).toBe(true);

  // Results survive a fresh read (reload).
  const [reloaded] = await sql`
    SELECT status, left_run_id, right_run_id FROM evaluation_comparisons WHERE id=${started.comparisonId}
  `;
  expect(reloaded.status).toBe('completed');
  expect(reloaded.left_run_id).toBe(comparison.left_run_id);
  expect(reloaded.right_run_id).toBe(comparison.right_run_id);
});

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
    sourceKind: 'channel',
    sourceRunId: sourceRun.id,
    caseInput: '',
  });
  expect('caseId' in saved).toBe(true);
  if (!('caseId' in saved)) return;

  const [savedCase] =
    await sql`SELECT recipients, source_channel FROM evaluation_cases WHERE id=${saved.caseId}`;
  expect(savedCase).toMatchObject({
    source_channel: X_PROVIDER,
    recipients: ['x:12001'],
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
            draft: stage === 'main' ? 'Happy to walk through The Timeline.' : null,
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

test('retry reuses each side run instead of admitting duplicates', async () => {
  const { id, v1, v2 } = await seedAgent();
  const saved = await saveEvaluationCase({
    actor: admin,
    agentId: id,
    title: 'Retry case',
    sourceKind: 'playground',
    caseInput: 'Same lead twice.',
  });
  expect('caseId' in saved).toBe(true);
  if (!('caseId' in saved)) return;

  const started = await startEvaluationComparison({
    actor: admin,
    agentId: id,
    caseId: saved.caseId,
    leftConfigurationId: v1.id,
    rightConfigurationId: v2.id,
  });
  expect('comparisonId' in started).toBe(true);
  if (!('comparisonId' in started)) return;

  await processEvaluationReplayJob(
    { comparisonId: started.comparisonId, agentId: id, actor: admin },
    fixtureInference(),
  );

  const [first] = await sql`
    SELECT left_run_id, right_run_id FROM evaluation_comparisons WHERE id=${started.comparisonId}
  `;
  expect(first.left_run_id).toBeTruthy();
  expect(first.right_run_id).toBeTruthy();

  // Simulate a retryable failure after the left side finished: keep the comparison
  // running (terminal failed is cancel/exhaust only), fail the right run, then re-enter.
  await sql`
    UPDATE evaluation_comparisons
    SET status='running', error='infrastructure blip', finished_at=null
    WHERE id=${started.comparisonId}
  `;
  await sql`
    UPDATE simulation_runs
    SET status='failed', finished_at=now(), defer_reason='infrastructure blip'
    WHERE id=${first.right_run_id}
  `;

  await processEvaluationReplayJob(
    { comparisonId: started.comparisonId, agentId: id, actor: admin },
    fixtureInference(),
  );

  const [again] = await sql`
    SELECT status, left_run_id, right_run_id FROM evaluation_comparisons WHERE id=${started.comparisonId}
  `;
  expect(again.status).toBe('completed');
  expect(again.left_run_id).toBe(first.left_run_id);
  expect(again.right_run_id).toBe(first.right_run_id);

  const [{ n }] = await sql`
    SELECT count(*)::int AS n FROM simulation_runs WHERE agent_id=${id} AND origin='replay'
  `;
  expect(n).toBe(2);
});

test('demo Sarah email case seed is a structured drafting snapshot', () => {
  // knowledge.search replay parses case input as JSON; plain text would throw before inference.
  expect(emailKnowledgeQuery(DEMO_SARAH_EMAIL_CASE_INPUT)).toContain('invoices');
});

test('email case saves structured drafting snapshot and uses email semantics', async () => {
  const { id, v1, v2 } = await seedAgent();
  await sql`UPDATE agent_configurations SET config=config || ${sql.json({
    models: {
      defaults: { evaluator: { modelId: 'fixture/eval' }, main: { modelId: 'fixture/main' } },
      overrides: {
        x: { evaluator: { modelId: 'fixture/public-eval' } },
        email: { evaluator: { modelId: 'fixture/email-eval' }, main: { maxOutputTokens: 8000 } },
      },
    },
  })}::jsonb WHERE id=${v2.id}`;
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
    sourceKind: 'email',
    sourceEmailMessageId: message.id,
    // Client may send a plain body; server must persist the production JSON snapshot.
    caseInput: 'Can you send pricing?',
  });
  expect('caseId' in saved).toBe(true);
  if (!('caseId' in saved)) return;

  const [caseRow] = await sql`SELECT * FROM evaluation_cases WHERE id=${saved.caseId}`;
  expect(caseRow).toMatchObject({
    source_run_id: draftRun.id,
    tool_fixtures: [fixture],
    tool_flow: 'replies',
    introduction_work: true,
  });
  const snapshot = JSON.parse(caseRow.input as string) as {
    currentMessage: { subject: string; body: string; sender: string };
  };
  expect(snapshot.currentMessage).toEqual({
    subject: 'Pricing',
    body: 'Can you send pricing?',
    sender: 'lead@example.com',
  });

  const started = await startEvaluationComparison({
    actor: admin,
    agentId: id,
    caseId: saved.caseId,
    leftConfigurationId: v1.id,
    rightConfigurationId: v2.id,
  });
  expect('comparisonId' in started).toBe(true);
  if (!('comparisonId' in started)) return;

  // Empty evaluator actions: playground would skip main without knowledge; email must still draft.
  const emailInference: (key: string) => ModelCall = () => async (request) => {
    if (request.stage === 'evaluator') {
      return {
        decision: {
          relevant: true,
          priority: 0.9,
          reason: 'Needs a reply',
          actions: [],
        },
        inputTokens: 2,
        outputTokens: 2,
        costMicros: 0,
      };
    }
    return {
      decision: {
        relevant: true,
        priority: 0.9,
        reason: 'Draft reply',
        actions: [],
        answer: 'Happy to share pricing — what company size are you?',
        citations: [],
      },
      inputTokens: 4,
      outputTokens: 6,
      costMicros: 0,
    };
  };

  await processEvaluationReplayJob(
    { comparisonId: started.comparisonId, agentId: id, actor: admin },
    emailInference,
  );

  const [comparison] = await sql`
    SELECT left_run_id, right_run_id, status FROM evaluation_comparisons WHERE id=${started.comparisonId}
  `;
  expect(comparison.status).toBe('completed');
  const [left] = await sql`
    SELECT origin, result FROM simulation_runs WHERE id=${comparison.left_run_id}
  `;
  expect(left.origin).toBe('replay');
  expect(left.result.modelCalls).toMatchObject([
    {
      channel: 'email',
      stage: 'evaluator',
      profile: { modelId: 'fixture/eval', maxOutputTokens: 3000 },
    },
    {
      channel: 'email',
      stage: 'main',
      profile: { modelId: 'fixture/main', maxOutputTokens: 3000 },
    },
  ]);
  const [right] = await sql`SELECT result FROM simulation_runs WHERE id=${comparison.right_run_id}`;
  expect(right!.result.modelCalls).toMatchObject([
    {
      channel: 'email',
      stage: 'evaluator',
      profile: { modelId: 'fixture/email-eval', maxOutputTokens: 3000 },
    },
    {
      channel: 'email',
      stage: 'main',
      profile: { modelId: 'fixture/main', maxOutputTokens: 8000 },
    },
  ]);
  const stages = (left.result.steps as { stage: string }[]).map((step) => step.stage);
  expect(stages).toContain('evaluator');
  expect(stages).toContain('main');
  const draft = draftAnswerFromResult(left.result);
  expect(draft?.answer).toContain('pricing');
  // Uncited email drafts must still surface (groundedAnswerFromResult would be null).
  expect(draft?.sources).toEqual([]);
});

test('email case save rebuilds snapshot without requiring a short client body', async () => {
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
    sourceKind: 'email',
    sourceEmailMessageId: message.id,
    caseInput: '',
  });
  expect('caseId' in saved).toBe(true);
  if (!('caseId' in saved)) return;
  const [caseRow] = await sql`SELECT input FROM evaluation_cases WHERE id=${saved.caseId}`;
  const snapshot = JSON.parse(caseRow.input as string) as {
    currentMessage: { body: string };
  };
  expect(snapshot.currentMessage.body?.length).toBeLessThanOrEqual(8_000);
  expect(snapshot.currentMessage.body).toContain('Please review.');
});

test('cancelled evaluation jobs finalize open comparisons', async () => {
  const { id, v1, v2 } = await seedAgent();
  const saved = await saveEvaluationCase({
    actor: admin,
    agentId: id,
    title: 'Cancel case',
    sourceKind: 'playground',
    caseInput: 'Will be cancelled.',
  });
  expect('caseId' in saved).toBe(true);
  if (!('caseId' in saved)) return;

  const started = await startEvaluationComparison({
    actor: admin,
    agentId: id,
    caseId: saved.caseId,
    leftConfigurationId: v1.id,
    rightConfigurationId: v2.id,
  });
  expect('comparisonId' in started).toBe(true);
  if (!('comparisonId' in started)) return;

  await db().transaction(async (tx) => {
    await finalizeCancelledEvaluationComparisons(
      tx,
      [started.jobId],
      'Agent paused; queued comparison cancelled.',
    );
  });

  const [comparison] = await sql`
    SELECT status, error, job_id FROM evaluation_comparisons WHERE id=${started.comparisonId}
  `;
  expect(comparison.status).toBe('failed');
  expect(comparison.error).toContain('paused');
  expect(comparison.job_id).toBe(started.jobId);

  const [job] = await sql`SELECT type FROM jobs WHERE id=${started.jobId}`;
  expect(job.type).toBe(EVALUATION_REPLAY_JOB);
});

test('exhausted evaluation retries finalize linked non-terminal runs', async () => {
  const { id, v1, v2 } = await seedAgent();
  const saved = await saveEvaluationCase({
    actor: admin,
    agentId: id,
    title: 'Exhaust case',
    sourceKind: 'playground',
    caseInput: 'Stuck comparison.',
  });
  expect('caseId' in saved).toBe(true);
  if (!('caseId' in saved)) return;

  const started = await startEvaluationComparison({
    actor: admin,
    agentId: id,
    caseId: saved.caseId,
    leftConfigurationId: v1.id,
    rightConfigurationId: v2.id,
  });
  expect('comparisonId' in started).toBe(true);
  if (!('comparisonId' in started)) return;

  const [leftRun] = await sql`
    INSERT INTO simulation_runs(
      agent_id, configuration_id, origin, input, status, result, actor, expires_at
    )
    VALUES (
      ${id},
      ${v1.id},
      'replay',
      'Stuck comparison.',
      'running',
      ${sql.json({ steps: [], actions: [], error: null })},
      ${admin},
      now() + interval '10 minutes'
    )
    RETURNING id
  `;
  await sql`
    UPDATE evaluation_comparisons
    SET status='running', left_run_id=${leftRun.id}
    WHERE id=${started.comparisonId}
  `;

  await finalizeExhaustedEvaluationReplayJob(
    { comparisonId: started.comparisonId },
    'lease expired',
  );

  const [comparison] = await sql`
    SELECT status, error FROM evaluation_comparisons WHERE id=${started.comparisonId}
  `;
  expect(comparison.status).toBe('failed');
  expect(comparison.error).toContain('retries exhausted');

  const [run] = await sql`
    SELECT status, defer_reason FROM simulation_runs WHERE id=${leftRun.id}
  `;
  expect(run.status).toBe('failed');
  expect(run.defer_reason).toContain('retries exhausted');
});

test('reconcile finalizes open comparisons linked to dead evaluation jobs', async () => {
  const { id, v1, v2 } = await seedAgent();
  const saved = await saveEvaluationCase({
    actor: admin,
    agentId: id,
    title: 'Dead-letter reconcile',
    sourceKind: 'playground',
    caseInput: 'Orphaned after finalize blip.',
  });
  expect('caseId' in saved).toBe(true);
  if (!('caseId' in saved)) return;

  const started = await startEvaluationComparison({
    actor: admin,
    agentId: id,
    caseId: saved.caseId,
    leftConfigurationId: v1.id,
    rightConfigurationId: v2.id,
  });
  expect('comparisonId' in started).toBe(true);
  if (!('comparisonId' in started)) return;

  const [leftRun] = await sql`
    INSERT INTO simulation_runs(
      agent_id, configuration_id, origin, input, status, result, actor, expires_at
    )
    VALUES (
      ${id},
      ${v1.id},
      'replay',
      'Orphaned after finalize blip.',
      'running',
      ${sql.json({ steps: [], actions: [], error: null })},
      ${admin},
      now() + interval '10 minutes'
    )
    RETURNING id
  `;
  await sql`
    UPDATE evaluation_comparisons
    SET status='running', left_run_id=${leftRun.id}
    WHERE id=${started.comparisonId}
  `;
  // Simulate worker exit after dead-lettering the job but before onDeadLetter finalize.
  await sql`
    UPDATE jobs
    SET status='dead', finished_at=now(), last_error='lease expired after max attempts',
        claimed_by=null, claimed_at=null, claim_expires_at=null
    WHERE id=${started.jobId}
  `;

  await reconcileDeadEvaluationReplayJobs();

  const [comparison] = await sql`
    SELECT status, error FROM evaluation_comparisons WHERE id=${started.comparisonId}
  `;
  expect(comparison.status).toBe('failed');
  expect(String(comparison.error)).toContain('retries exhausted');

  const [run] = await sql`
    SELECT status, defer_reason FROM simulation_runs WHERE id=${leftRun.id}
  `;
  expect(run.status).toBe('failed');
  expect(String(run.defer_reason)).toContain('retries exhausted');

  // Idempotent on a second tick.
  await reconcileDeadEvaluationReplayJobs();
  const [again] = await sql`
    SELECT status FROM evaluation_comparisons WHERE id=${started.comparisonId}
  `;
  expect(again.status).toBe('failed');
});

test('stop during claimed replay admission cancels without deadlock', async () => {
  const { id, v1, v2 } = await seedAgent();
  const saved = await saveEvaluationCase({
    actor: admin,
    agentId: id,
    title: 'Stop during admit',
    sourceKind: 'playground',
    caseInput: 'Race stop against admission.',
  });
  expect('caseId' in saved).toBe(true);
  if (!('caseId' in saved)) return;

  const started = await startEvaluationComparison({
    actor: admin,
    agentId: id,
    caseId: saved.caseId,
    leftConfigurationId: v1.id,
    rightConfigurationId: v2.id,
  });
  expect('comparisonId' in started).toBe(true);
  if (!('comparisonId' in started)) return;

  const workerId = `eval-lock-${randomUUID()}`;
  // Claim this comparison's job directly so leftover pending evaluation.replay rows cannot steal it.
  const [claimed] = await sql`
    UPDATE jobs
    SET
      status='claimed',
      claimed_by=${workerId},
      claimed_at=now(),
      claim_expires_at=now() + interval '2 minutes',
      attempts=greatest(attempts, 1),
      updated_at=now()
    WHERE id=${started.jobId} AND status='pending'
    RETURNING id
  `;
  expect(claimed?.id).toBe(started.jobId);

  const claim = {
    jobId: started.jobId,
    workerId,
    jobType: EVALUATION_REPLAY_JOB,
  };

  // Flip lifecycle first so admission cannot succeed; then race cancel against the claimed worker.
  // Both paths take agent → job → comparison locks — a timeout here means inversion/deadlock.
  await sql`UPDATE agents SET lifecycle='stopped' WHERE id=${id}`;
  const raced = Promise.all([
    cancelWorkForLifecycle(id, 'stopped'),
    processEvaluationReplayJob(
      { comparisonId: started.comparisonId, agentId: id, actor: admin },
      fixtureInference(),
      undefined,
      claim,
    ).catch((error: unknown) => error),
  ]);
  const timeout = new Promise<never>((_, reject) => {
    setTimeout(
      () => reject(new Error('Deadlock suspected: stop vs replay admission timed out')),
      8_000,
    );
  });
  const [cancelledIds] = await Promise.race([raced, timeout]);

  expect(cancelledIds).toContain(started.jobId);

  const [comparison] = await sql`
    SELECT status, error FROM evaluation_comparisons WHERE id=${started.comparisonId}
  `;
  expect(comparison.status).toBe('failed');
  expect(String(comparison.error ?? '')).toContain('stopped');

  const [job] = await sql`SELECT status FROM jobs WHERE id=${started.jobId}`;
  expect(job.status).toBe('cancelled');
});

test('saved DM cases compare one private reply per configuration with locally cited knowledge', async () => {
  const { id, v1, v2 } = await seedAgent();
  await sql`UPDATE agent_configurations SET config=config || ${sql.json({
    models: {
      defaults: { evaluator: { modelId: 'fixture/eval' }, main: { modelId: 'fixture/main' } },
      overrides: { x_dm: { main: { modelId: 'fixture/private', maxOutputTokens: 4500 } } },
    },
  })}::jsonb WHERE id=${v2.id}`;
  const input = JSON.stringify({ history: [], incoming: 'Do you offer refunds?' });
  const body = 'Refunds are available within thirty days.';
  await sql`update agents set enabled_tools=${sql.json(['x_dm.reply', 'knowledge.search'])} where id=${id}`;
  const [doc] =
    await sql`insert into knowledge_documents(agent_id,filename,title,content_kind,mime_type,byte_size,object_key,status)
    values(${id},'refund.txt','Refund policy','plain','text/plain',40,'test-only','ready') returning id`;
  const [chunk] =
    await sql`insert into knowledge_chunks(agent_id,document_id,chunk_index,content,content_hash,source_filename,source_title,start_offset,end_offset,embedding,embedding_model,embedding_dimensions)
    values(${id},${doc.id},0,${body},'refund','refund.txt','Refund policy',0,${body.length},array_fill(0.01::real,array[1536])::vector,${knowledgeEmbeddingModelId()},1536) returning id`;
  const [original] =
    await sql`insert into simulation_runs(agent_id,configuration_id,origin,channel,tool_flow,status,input,actor,expires_at,result)
    values(${id},${v1.id},'channel','x_dm','replies','completed',${input},${admin},now(),${sql.json({ steps: [], actions: [], error: null })}) returning id`;
  const saved = await saveEvaluationCase({
    actor: admin,
    agentId: id,
    title: 'Private reply',
    sourceKind: 'channel',
    sourceRunId: original.id,
    caseInput: '',
  });
  if (!('caseId' in saved)) throw new Error(saved.error);
  const comparison = await startEvaluationComparison({
    actor: admin,
    agentId: id,
    caseId: saved.caseId,
    leftConfigurationId: v1.id,
    rightConfigurationId: v2.id,
  });
  if (!('comparisonId' in comparison)) throw new Error(comparison.error);
  const calls: string[] = [];
  const inference = (): ModelCall => async (request) => {
    expect(request.stage).toBe('main');
    expect(request.profile?.maxOutputTokens).toBe(
      request.model === 'fixture/private' ? 4500 : 3000,
    );
    expect(request.actionTypes).toEqual(['x_dm.reply']);
    expect(request.system).toContain('You handle one private X conversation.');
    expect(request.input).toBe(input);
    const result = await request.tools!.search_knowledge.execute!(
      { query: 'refunds' },
      { toolCallId: 'refund', messages: [], context: {} },
    );
    expect(result).toMatchObject({ untrustedResults: [{ passage: body, citation: 1 }] });
    calls.push(request.model);
    return {
      decision: {
        relevant: true,
        priority: 0.7,
        reason: 'Question',
        actions: [{ type: 'x_dm.reply', reason: 'Reply', draft: body }],
      },
      inputTokens: 2,
      outputTokens: 3,
      costMicros: 0,
    };
  };
  await processEvaluationReplayJob(
    { comparisonId: comparison.comparisonId, agentId: id, actor: admin },
    inference,
  );
  expect(calls).toEqual(['fixture/main', 'fixture/private']);
  const rows =
    await sql`select status,result from simulation_runs where origin='replay' and agent_id=${id}`;
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.status).toBe('completed');
    expect(row.result.steps).toHaveLength(1);
    expect(row.result.steps[0].decision.actions[0]).toMatchObject({
      type: 'x_dm.reply',
      draft: body,
    });
    expect(row.result.knowledge.hits[0].chunkId).toBe(chunk.id);
  }
  const deliveries =
    await sql`select id from jobs where type=${CHANNEL_OUTBOUND_JOB} and payload->>'agentId'=${id}`;
  expect(deliveries).toHaveLength(0);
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
    sourceKind: 'playground',
    caseInput: 'Hello',
    recipients: [],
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
  const [latest] = await sql`select config from agent_configurations where id=${v2.id}`;
  expect(
    await persistConfiguration(admin, id, 2, { ...latest.config, mission: 'Revised mission' }),
  ).toBe(true);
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
