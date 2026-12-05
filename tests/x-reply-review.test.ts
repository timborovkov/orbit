import { afterAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { budgetDefaults } from '@/lib/budgets';
import { loadPolicyContext } from '@/lib/policy/gateway';
import { processSimulationRunForOrigin } from '@/lib/runtime/execute';
import type { ModelCall } from '@/lib/runtime/simulation';
import { createToolStepGate } from '@/lib/runtime/tool-steps';
import { channelActionTools } from '@/lib/runtime/tools/channel-actions';
import { loadReplyFeedback } from '@/lib/runtime/x/reply-feedback';
import { setManualXReplyReview } from '@/lib/server/manual-x-reply-cutover';
import { reviewXReply, reviewXReplyInput } from '@/lib/server/manual-x-reply-reviews';
import { applyXReplyPreference } from '@/lib/server/x-reply-preferences';

const databaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgres://orbit:orbit_dev@127.0.0.1:5432/orbit_test';
if (!new URL(databaseUrl).pathname.endsWith('/orbit_test')) throw new Error('Use orbit_test.');
process.env.DATABASE_URL = databaseUrl;
const sql = postgres(databaseUrl);
const actor = 'manual-x-fixture@example.test';
const ids: string[] = [];
const fixtureBudgets = { ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null };
const blank = { steps: [], actions: [], error: null };

async function agent(lifecycle: 'paused' | 'live') {
  const id = randomUUID();
  ids.push(id);
  await sql`insert into agents (id, name, mission, lifecycle, budgets, enabled_tools)
    values (${id}, ${'Reply review fixture ' + id}, 'Help with delivery history.', ${lifecycle},
      ${sql.json(fixtureBudgets)}, '["x.reply"]')`;
  await sql`insert into agent_configurations (agent_id, version, config, actor)
    select ${id}, 1, config || jsonb_build_object('name', ${'Reply review fixture ' + id}::text), ${actor} from templates where id = 'sales'`;
  return id;
}

afterAll(async () => {
  for (const id of ids) {
    await sql`delete from outbound_actions where agent_id = ${id}`;
    await sql`delete from policy_decisions where agent_id = ${id}`;
    await sql`delete from action_intents where agent_id = ${id}`;
    await sql`delete from usage_counters where agent_id = ${id}`;
    await sql`delete from source_events where agent_id = ${id}`;
    await sql`delete from simulation_runs where agent_id = ${id}`;
    await sql`delete from jobs where payload->>'agentId' = ${id}`;
    await sql`delete from agent_configurations where agent_id = ${id}`;
    await sql`delete from agents where id = ${id}`;
  }
  await sql`delete from audit where actor = ${actor}`;
  await sql.end();
});

const submit = (input: Record<string, unknown>) =>
  reviewXReply(actor, reviewXReplyInput.parse(input));

test('imports 76 written drafts across 70 posts while paused and learns only from deliberate outcomes', async () => {
  const agentId = await agent('paused');
  const second = await agent('paused');
  await sql`
    with saved as (
      insert into simulation_runs (agent_id, configuration_id, input, origin, channel, status, result, actor, expires_at)
      select ${agentId}, c.id, 'Work history audit fixture ' || n, 'discovery', 'x', 'completed',
        jsonb_build_object('steps', '[]'::jsonb, 'error', null, 'actions', jsonb_build_array(
          jsonb_build_object('type', case when n % 2 = 0 then 'reply' else 'x.reply' end,
            'draft', case when n < 77 then 'Audit opening ' || n || '. Three supporting facts.' end,
            'reason', 'The author asked about work history.', 'policy', 'suppressed'))),
        ${actor}, now()
      from generate_series(1, 78) n
      cross join agent_configurations c where c.agent_id = ${agentId}
      returning id, input
    )
    insert into source_events (agent_id, provider, provider_event_id, account_id, thread_id, payload, text,
      author_id, author_username, run_id)
    select ${agentId}, 'x', (1000 + ((split_part(input, ' ', 5)::int - 1) % 70))::text,
      split_part(input, ' ', 5), '2001', '{}', input, '101', 'fixture-author', id from saved
  `;
  const [legacyQueued] = await sql`
    insert into action_intents (agent_id, run_id, action_type, payload, idempotency_key, decision)
    select ${agentId}, id, 'x.reply', jsonb_build_object('draft', result->'actions'->0->>'draft'),
      'manual-fixture:' || id, 'allow'
    from simulation_runs where agent_id = ${agentId} and input = 'Work history audit fixture 1'
    returning id, run_id
  `;
  await sql`update simulation_runs set result = jsonb_set(result, '{actions,0,intentId}',
    to_jsonb(${legacyQueued!.id}::text), true) where id = ${legacyQueued!.run_id}`;
  await sql`insert into outbound_actions(agent_id, intent_id, action_type, status, idempotency_key, body)
    values (${agentId}, ${legacyQueued!.id}, 'x.reply', 'queued', ${'manual-out:' + agentId}, 'Fixture')`;
  expect(await setManualXReplyReview(actor, agentId, true)).toEqual({});
  const [inventory] = await sql`select count(*)::int drafts, count(distinct post_id)::int posts
    from x_reply_reviews where agent_id = ${agentId}`;
  expect(inventory).toEqual({ drafts: 76, posts: 70 });
  expect((await sql`select status from outbound_actions where agent_id = ${agentId}`)[0]).toEqual({
    status: 'blocked',
  });
  const [one, sibling] = await sql`select id, revision, original_draft from x_reply_reviews
    where agent_id = ${agentId} and post_id = '1000' order by original_draft`;
  const base = { agentId, reviewId: one!.id, revision: 0 };
  expect(
    await submit({ ...base, operation: 'edit', text: 'Audit opening 1. One supporting fact.' }),
  ).toHaveProperty('message');
  expect(await submit({ ...base, operation: 'edit', text: 'A stale edit' })).toHaveProperty(
    'error',
  );
  const opened = await submit({
    ...base,
    revision: 1,
    operation: 'open',
    text: 'Audit opening 1. One supporting fact.',
  });
  expect(opened.href).toContain('in_reply_to=1000');
  expect(new URL(opened.href!).searchParams.get('text')).toBe(
    'Audit opening 1. One supporting fact.',
  );
  expect(await loadReplyFeedback(agentId, 'main', 'audit')).toEqual([]);

  const posted = {
    ...base,
    revision: 1,
    operation: 'posted',
    text: 'Audit opening 1.',
    url: 'https://x.com/fixture/status/9401',
  };
  const [first, duplicate] = await Promise.all([submit(posted), submit(posted)]);
  expect(first).toHaveProperty('message');
  expect(duplicate).toHaveProperty('message');
  expect(
    await submit({ ...base, revision: 1, operation: 'rejected', category: 'conversation' }),
  ).toHaveProperty('error');
  expect(
    await submit({
      agentId,
      reviewId: sibling!.id,
      revision: 0,
      operation: 'open',
      text: sibling!.original_draft,
    }),
  ).toHaveProperty('error');
  expect(
    await submit({
      agentId,
      reviewId: sibling!.id,
      revision: 0,
      operation: 'open',
      text: sibling!.original_draft,
      acknowledged: 1,
    }),
  ).toHaveProperty('href');
  expect(
    await submit({ agentId, reviewId: sibling!.id, revision: 0, operation: 'dismissed' }),
  ).toHaveProperty('message');

  const toReject = await sql`select id from x_reply_reviews where agent_id = ${agentId}
    and post_id in ('1001', '1002', '1003') order by post_id, original_draft`;
  const chosen = [toReject[0]!, toReject[2]!, toReject[4]!];
  for (const draft of chosen) {
    expect(
      await submit({
        agentId,
        reviewId: draft.id,
        revision: 0,
        operation: 'rejected',
        category: 'conversation',
        note: 'The thread is bait.',
      }),
    ).toHaveProperty('message');
  }
  const voice = await loadReplyFeedback(agentId, 'main', 'audit');
  expect(voice).toMatchObject([
    { id: one!.id, kind: 'edited', original: one!.original_draft, final: 'Audit opening 1.' },
  ]);
  const evaluator = await loadReplyFeedback(agentId, 'evaluator', 'work history audit');
  expect(evaluator).toHaveLength(3);
  expect(evaluator[0]).not.toHaveProperty('original');
  expect(await loadReplyFeedback(second, 'main', 'audit', [one!.id])).toEqual([]);
  expect(
    await applyXReplyPreference(actor, {
      agentId,
      kind: 'conversation',
      text: 'Skip engagement bait.',
      targets: [agentId + ':1', second + ':1'],
    }),
  ).toHaveProperty('message');
  expect(await loadReplyFeedback(second, 'evaluator', 'work history audit')).toEqual([]);
  expect(
    (
      await sql`select version, config->>'engagementCriteria' as criteria
    from agent_configurations where agent_id = ${second} order by version desc limit 1`
    )[0],
  ).toMatchObject({ version: 2, criteria: expect.stringContaining('Skip engagement bait.') });
  expect((await sql`select lifecycle from agents where id = ${agentId}`)[0]).toEqual({
    lifecycle: 'paused',
  });

  // Turning manual mode off leaves converted approvals permanently retired.
  expect(await setManualXReplyReview(actor, agentId, false)).toEqual({});
  expect(
    (
      await sql`select moved_to_manual_review, decision from action_intents where id = ${legacyQueued!.id}`
    )[0],
  ).toEqual({ moved_to_manual_review: true, decision: 'suppressed' });
  expect(await setManualXReplyReview(actor, agentId, true)).toEqual({});
  expect(
    (await sql`select count(*)::int drafts from x_reply_reviews where agent_id = ${agentId}`)[0]
      ?.drafts,
  ).toBe(76);

  const [race] =
    await sql`select id from x_reply_reviews where agent_id = ${agentId} and post_id = '1050'`;
  const raceInput = { agentId, reviewId: race!.id, revision: 0 };
  const raced = await Promise.all([
    submit({ ...raceInput, operation: 'rejected', category: 'wording' }),
    submit({ ...raceInput, operation: 'dismissed' }),
  ]);
  expect(raced.filter((result) => result.message)).toHaveLength(1);
  expect(raced.filter((result) => result.error)).toHaveLength(1);

  // A replay still verifies the owner of referenced examples before showing them to inference.
  const replayAgent = await agent('live');
  const [row] =
    await sql`insert into simulation_runs (agent_id, configuration_id, origin, status, input, actor, expires_at, result)
    select ${replayAgent}, id, 'replay', 'queued', 'Work history audit', ${actor}, now(), ${sql.json(blank)}
    from agent_configurations where agent_id = ${replayAgent} returning id`;
  const call: ModelCall = async (request) => {
    expect(JSON.parse(request.input).untrustedXReplyReviews).toBeUndefined();
    return {
      decision: { relevant: false, priority: 0, reason: 'Skip.', actions: [] },
      inputTokens: 0,
      outputTokens: 0,
    };
  };
  const previous = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'fixture-manual-x';
  try {
    await processSimulationRunForOrigin(row!.id, 'replay', () => call, undefined, undefined, {
      channel: 'x',
      recallQuery: 'Work history audit',
      xReplyFeedback: { evaluator: [one!.id], main: [one!.id] },
    });
  } finally {
    if (previous === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previous;
  }
  expect((await sql`select status from simulation_runs where id = ${row!.id}`)[0]).toEqual({
    status: 'completed',
  });
});

test('response planning and the named X tool persist manual drafts and report simulated feedback', async () => {
  const agentId = await agent('live');
  expect(await setManualXReplyReview(actor, agentId, true)).toEqual({});
  const previous = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'fixture-manual-x';
  try {
    const runIds = [];
    for (const postId of ['5100', '5101']) {
      const [row] = await sql`insert into simulation_runs
        (agent_id, configuration_id, origin, channel, status, input, actor, expires_at, result)
        select ${agentId}, id, 'channel', 'x', 'queued', 'Work history audit', ${actor}, now(), ${sql.json(blank)}
        from agent_configurations where agent_id = ${agentId} returning id`;
      runIds.push(row!.id);
      await sql`insert into source_events (agent_id, provider, provider_event_id, payload, text, author_id, run_id)
        values (${agentId}, 'x', ${postId}, '{}', 'Work history audit', '5102', ${row!.id})`;
    }
    const inference: ModelCall = async (request) => ({
      decision: {
        relevant: true,
        priority: 0.9,
        reason: 'The author asks about an audit.',
        replyFeedbackCitations: [1, 3],
        needsPublicSearch: false,
        answer: null,
        citations: [],
        memoryCitations: [],
        actions: [
          {
            type: 'x.reply',
            draft: request.stage === 'main' ? 'Keep an audit trail.' : null,
            reason: 'The author asks about an audit.',
          },
        ],
      },
      inputTokens: 0,
      outputTokens: 0,
    });
    await processSimulationRunForOrigin(runIds[0]!, 'channel', () => inference);
    const [review] = await sql`select id from x_reply_reviews where run_id = ${runIds[0]!}`;
    expect(review).toBeDefined();
    await submit({
      agentId,
      reviewId: review!.id,
      revision: 0,
      operation: 'posted',
      text: 'Keep an audit trail.',
      url: '',
    });
    await processSimulationRunForOrigin(runIds[1]!, 'channel', () => inference);
    const [completed] =
      await sql`select status, result from simulation_runs where id = ${runIds[1]!}`;
    expect(completed).toMatchObject({ status: 'completed' });
    expect(
      completed?.result.steps.map((step: { replyFeedback?: unknown }) => step.replyFeedback),
    ).toEqual([
      [{ id: review!.id, kind: 'posted', cited: true }],
      [{ id: review!.id, kind: 'posted', cited: true }],
    ]);
    const token = randomUUID();
    await sql`update simulation_runs set status='running', execution_token=${token},
      expires_at=now()+interval '1 minute' where id=${runIds[1]!}`;
    const policy = await loadPolicyContext(agentId, actor, runIds[1]!);
    const tools = await channelActionTools({
      policy: policy!,
      gate: createToolStepGate(2),
      executionToken: token,
      calls: [],
    });
    const result = await tools.x_reply!.execute!(
      { draft: 'Keep one clear record.', reason: 'Useful audit discussion.' },
      { toolCallId: 'fixture-call', messages: [], context: {} },
    );
    expect(result).toMatchObject({ status: 'manual-review' });
    expect(
      (await sql`select count(*)::int as count from outbound_actions where agent_id=${agentId}`)[0]
        ?.count,
    ).toBe(0);
    expect(
      (
        await sql`select count(*)::int as count from jobs where type='channel.outbound'
      and payload->>'agentId'=${agentId}`
      )[0]?.count,
    ).toBe(0);
  } finally {
    if (previous === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previous;
  }
});

test('cutover preserves a later draft that reused a sent intent and disables an allowed intent before enqueue', async () => {
  const agentId = await agent('paused');
  async function saveDraft(postId: string, accountId: string, originalDraft: string) {
    const action = {
      type: 'x.reply',
      draft: originalDraft,
      reason: 'The author asked about work history.',
    };
    const result = {
      steps: [{ stage: 'main', decision: { actions: [action] } }],
      actions: [action],
      error: null,
    };
    const [run] = await sql`insert into simulation_runs
      (agent_id, configuration_id, origin, channel, status, input, actor, expires_at, result)
      select ${agentId}, id, 'discovery', 'x', 'completed', 'Work history audit', ${actor}, now(),
        ${sql.json(result)} from agent_configurations where agent_id = ${agentId} returning id`;
    await sql`insert into source_events
      (agent_id, provider, provider_event_id, account_id, payload, text, author_id, run_id)
      values (${agentId}, 'x', ${postId}, ${accountId}, '{}', 'Work history audit', '101', ${run!.id})`;
    return run!.id;
  }
  async function allowDraft(runId: string, draft: string) {
    const [intent] = await sql`insert into action_intents
      (agent_id, run_id, action_type, payload, idempotency_key, decision)
      values (${agentId}, ${runId}, 'x.reply', ${sql.json({ draft })}, ${'race-fixture:' + runId}, 'allow')
      returning id`;
    return intent!.id;
  }

  const sentDraft = 'One opening.';
  const laterDraft = 'A distinct opening.';
  const sentRun = await saveDraft('6100', '101', sentDraft);
  const laterRun = await saveDraft('6100', '102', laterDraft);
  const allowedRun = await saveDraft('6101', '101', 'Waiting for enqueue.');
  const sentIntent = await allowDraft(sentRun, sentDraft);
  const allowedIntent = await allowDraft(allowedRun, 'Waiting for enqueue.');
  await sql`insert into outbound_actions
    (agent_id, intent_id, action_type, idempotency_key, status, body, provider, dispatched_at)
    values (${agentId}, ${sentIntent}, 'x.reply', ${'sent-fixture:' + sentRun}, 'sent', ${sentDraft}, 'x-fixture', now())`;
  const sharedResult = { type: 'x.reply', draft: sentDraft, intentId: sentIntent };
  await sql`update simulation_runs set result = jsonb_set(result, '{actions,0}', ${sql.json(sharedResult)})
    where id in (${sentRun}, ${laterRun})`;
  await sql`update simulation_runs set result = jsonb_set(result, '{actions,0,intentId}', to_jsonb(${allowedIntent}::text))
    where id = ${allowedRun}`;

  expect(await setManualXReplyReview(actor, agentId, true)).toEqual({});
  expect(await setManualXReplyReview(actor, agentId, false)).toEqual({});
  expect(
    Array.from(
      await sql`select post_id, original_draft from x_reply_reviews where agent_id = ${agentId} order by post_id`,
    ),
  ).toEqual([
    { post_id: '6100', original_draft: laterDraft },
    { post_id: '6101', original_draft: 'Waiting for enqueue.' },
  ]);
  expect(
    (
      await sql`select decision, moved_to_manual_review from action_intents where id = ${allowedIntent}`
    )[0],
  ).toEqual({ decision: 'suppressed', moved_to_manual_review: true });
  expect(
    (
      await sql`select decision, moved_to_manual_review from action_intents where id = ${sentIntent}`
    )[0],
  ).toEqual({ decision: 'allow', moved_to_manual_review: false });
});
