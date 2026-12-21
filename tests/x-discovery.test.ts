import { afterAll, expect, spyOn, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { budgetDefaults } from '@/lib/budgets';
import { db } from '@/lib/db';
import { loadPolicyContext } from '@/lib/policy/gateway';
import { claimJobs, completeJob, failJob, releaseClaim } from '@/lib/queue/jobs';
import {
  CHANNEL_EVENT_JOB,
  ingestChannelEvent,
  persistChannelEvent,
  processChannelEventJob,
} from '@/lib/runtime/channels/ingest';
import { loadChannelThread } from '@/lib/runtime/channels/thread';
import type { ChannelAction } from '@/lib/runtime/channels/types';
import { configSchema } from '@/lib/runtime/config';
import { isRetryableInfrastructureError, RetryableInfrastructureError } from '@/lib/runtime/errors';
import { processSimulationJob, processSimulationRunForOrigin } from '@/lib/runtime/execute';
import { feedTools } from '@/lib/runtime/feeds/tool';
import { HISTORY_SEARCH } from '@/lib/runtime/memory/types';
import { RateLimitedInference } from '@/lib/runtime/openrouter';
import { processOutboundJob } from '@/lib/runtime/outbound/process';
import { CHANNEL_OUTBOUND_JOB } from '@/lib/runtime/outbound/types';
import { publishingHistory } from '@/lib/runtime/routines/history';
import { processPublicationMetrics, PUBLICATION_METRICS_JOB } from '@/lib/runtime/routines/metrics';
import { publishingTools } from '@/lib/runtime/routines/tools';
import { encryptSecret } from '@/lib/runtime/secrets';
import type { ModelCall } from '@/lib/runtime/simulation';
import { createToolStepGate } from '@/lib/runtime/tool-steps';
import { defaultDiscoveryFilters } from '@/lib/runtime/x/discovery-filters';
import { loadRecentlyEngagedAuthorIds } from '@/lib/runtime/x/discovery-filters/server';
import { discoveryApprovalBlockReason } from '@/lib/runtime/x/discovery-filters/staleness';
import { processXEngagement } from '@/lib/runtime/x/engagement';
import {
  createFixtureXSearchAdapter,
  FIXTURE_X_POSTS,
  FIXTURE_X_REPLY_POST,
} from '@/lib/runtime/x/fixture';
import { relationshipStatus } from '@/lib/runtime/x/following/provider';
import { followingTools } from '@/lib/runtime/x/following/tools';
import { processFollowing, scheduleFollowing } from '@/lib/runtime/x/following/work';
import { createLiveXSearchAdapter } from '@/lib/runtime/x/live';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { processXOwnReplies } from '@/lib/runtime/x/own-replies';
import { ensureDiscoveryPollJob, processDiscoveryPoll } from '@/lib/runtime/x/poll';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { validateXReplyApproval, xReplySecretSubject } from '@/lib/runtime/x/reply';
import { legacyXReplyKey, X_REPLY_ACTION, xReplyKey } from '@/lib/runtime/x/reply-input';
import {
  X_DISCOVERY_POLL_JOB,
  X_ENGAGEMENT_JOB,
  X_MENTIONS_JOB,
  X_OWN_REPLIES_JOB,
  X_PROVIDER,
  X_PUBLICATION_JOB,
  type XSearchRequest,
} from '@/lib/runtime/x/types';
import { processXMentions, processXPublication } from '@/lib/runtime/x/work';
import { createAgentFromTemplate } from '@/lib/server/agents-mutations';
import { persistGlobalPause } from '@/lib/server/controls-mutations';
import { previewDiscoveryQuery } from '@/lib/server/discovery-preview';
import {
  persistApprovalTools,
  persistBudgets,
  persistLifecycle,
} from '@/lib/server/lifecycle-mutations';
import { selectAgentMemoryEvidence } from '@/lib/server/memory-queries';
import {
  persistChannelGrant,
  persistFeedGrant,
  recordConsent,
  reviewProposedAction,
} from '@/lib/server/policy-mutations';
import { persistTregGrants } from '@/lib/server/research-mutations';
import { persistToolExceptions } from '@/lib/server/tool-access-mutations';
import { persistConfiguration } from '@/lib/server/workspace-mutations';
import {
  connectXReplyAccount,
  disconnectXReplyAccount,
  finishXOAuth,
  queueXPublicationPreview,
  recordXReplyApproval,
  saveXPublishingSettings,
} from '@/lib/server/x-reply-connection';

import { completeRun } from './completed-run';
import xAccountsFixture from './fixtures/x/agent-accounts.json';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
process.env.DATABASE_URL = databaseUrl;
const sql = postgres(databaseUrl);
const ids: string[] = [];
const admin = 'admin@example.test';
const signal = new AbortController().signal;
const workerId = 'x-reply-test';
const [initialControls] = await sql`SELECT paused FROM controls WHERE id=1`;
const originalKey = process.env.OPENROUTER_API_KEY;

afterAll(async () => {
  try {
    if (originalKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalKey;
    await sql`UPDATE controls SET paused=${initialControls!.paused} WHERE id=1`;
    for (const id of ids) {
      await sql`DELETE FROM follow_ups WHERE agent_id=${id}`;
      await sql`DELETE FROM source_events WHERE agent_id=${id}`;
      await sql`DELETE FROM discovery_cursors WHERE agent_id=${id}`;
      await sql`DELETE FROM policy_decisions WHERE agent_id=${id}`;
      await sql`DELETE FROM outbound_actions WHERE agent_id=${id}`;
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

async function createAgent(name: string, query: string, lifecycle = 'shadow') {
  const id = randomUUID();
  ids.push(id);
  const [template] = await sql`SELECT config FROM templates WHERE id='sales'`;
  const config = {
    ...template!.config,
    name,
    xSearchQuery: query,
    routines: { 'x.public-replies': { delaySeconds: 0 } },
  };
  await sql`INSERT INTO agents(id,name,mission,lifecycle,budgets,enabled_tools)
    VALUES(${id},${name},${config.mission},${lifecycle},${sql.json(budgetDefaults)},${sql.json([])})`;
  await sql`INSERT INTO agent_configurations(agent_id,version,config,actor)
    VALUES(${id},1,${sql.json(config)},${admin})`;
  return id;
}

test('feed tool reads the owning account and checks the current grant on every page', async () => {
  const agentId = await createAgent('Feed reader', '*');
  const executionToken = randomUUID();
  const [run] =
    await sql`INSERT INTO simulation_runs(agent_id, configuration_id, input, actor, origin, status, result, expires_at, execution_token)
    SELECT ${agentId}, id, '', ${admin}, 'discovery', 'running', '{"actions":[],"steps":[],"error":null}'::jsonb, now() + interval '1 minute', ${executionToken}
    FROM agent_configurations WHERE agent_id=${agentId} RETURNING id`;
  const makeTools = async (steps = 3) =>
    feedTools({
      policy: (await loadPolicyContext(agentId, admin, run!.id))!,
      executionToken,
      gate: createToolStepGate(steps),
      signal,
      calls: [],
    });
  expect(await makeTools()).toEqual({});
  await persistFeedGrant(admin, agentId, true);
  const feed = (await makeTools()).social_feed!;
  const call = (toolCallId: string) =>
    feed.execute!({ provider: 'x' }, { toolCallId, messages: [], context: {} });
  const originalKey = process.env.ORBIT_ENCRYPTION_KEY;
  process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
  const provider = spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({ meta: { result_count: 0 } }),
  );
  try {
    const encrypted = encryptSecret(xReplySecretSubject(agentId), 'fixture-feed-token');
    await sql`INSERT INTO x_reply_credentials(agent_id,user_id,username,encrypted_token)
      VALUES(${agentId},'123','feed_fixture',${encrypted})`;
    await sql`UPDATE agents SET budgets=budgets || '{"dailySpendCents":0,"monthlySpendCents":0}'::jsonb WHERE id=${agentId}`;
    expect(await call('first')).toEqual({ untrustedPosts: [], nextCursor: null });
    expect(String(provider.mock.calls[0]?.[0])).toContain(
      '/users/123/timelines/reverse_chronological',
    );
    const usage =
      await sql`SELECT requests FROM usage_counters WHERE agent_id=${agentId} ORDER BY period`;
    expect(usage.map(({ requests }) => Number(requests))).toEqual([1, 1]);
    await sql`UPDATE agents SET budgets=budgets || '{"dailyRequests":1}'::jsonb WHERE id=${agentId}`;
    expect(await call('over-budget')).toHaveProperty('error', 'Feed access denied.');
    await sql`UPDATE agents SET budgets=${sql.json(budgetDefaults)} WHERE id=${agentId}`;
    await persistFeedGrant(admin, agentId, false);
    expect(await call('revoked')).toHaveProperty('error', 'Feed access denied.');
    expect(await call('exhausted')).toHaveProperty(
      'error',
      'Maximum tool steps for this run reached.',
    );
    expect(provider).toHaveBeenCalledTimes(1);

    await persistFeedGrant(admin, agentId, true);
    expect((await makeTools()).review_feed_post).toBeDefined();
    await sql`UPDATE agents SET lifecycle='live' WHERE id=${agentId}`;
    expect((await makeTools()).review_feed_post).toBeUndefined();
    await sql`UPDATE agents SET lifecycle='shadow' WHERE id=${agentId}`;
    const createdAt = new Date().toISOString();
    const searchPost = {
      id: '455',
      text: 'Found by search first',
      authorId: '789',
      createdAt,
      lang: 'en',
      raw: { lang: 'en' },
    };
    const poll = (posts: (typeof searchPost)[], evaluate: boolean) =>
      processDiscoveryPoll({ payload: { agentId } }, signal, {
        adapter: createFixtureXSearchAdapter(posts),
        evaluate,
      });
    expect(await poll([searchPost], false)).toMatchObject({ inserted: 1 });
    const tools = await makeTools(4);
    const context = { messages: [], context: {}, toolCallId: 'read-for-review' };
    provider.mockResolvedValueOnce(
      Response.json({
        data: [
          { id: '455', author_id: '789', text: searchPost.text },
          {
            id: '456',
            author_id: '789',
            text: 'A feed post',
            created_at: createdAt,
            lang: 'en',
            public_metrics: { like_count: 12 },
            referenced_tweets: [{ type: 'retweeted', id: '101' }],
          },
        ],
        includes: {
          users: [{ id: '789', username: 'reader', public_metrics: { followers_count: 150 } }],
        },
        meta: { result_count: 2 },
      }),
    );
    await tools.social_feed!.execute!({ provider: 'x' }, context);
    const review = (postId: string) =>
      tools.review_feed_post!.execute!({ postId }, { ...context, toolCallId: 'review-' + postId });
    expect(await review('555')).toHaveProperty('error');
    expect(await review('455')).toEqual({ status: 'This post was already discovered.' });
    expect(await review('456')).toEqual({ status: 'Queued for reply evaluation.' });
    const [source] =
      await sql`SELECT author_id,payload FROM source_events WHERE agent_id=${agentId} AND provider_event_id='456'`;
    expect(source?.author_id).toBe('789');
    expect(source?.payload).toMatchObject({
      kind: 'feed-post',
      accountId: '123',
      shadowFeedDraft: true,
    });
    expect(
      (
        await sql`SELECT payload FROM jobs WHERE payload->>'agentId'=${agentId} AND type='channel.event'`
      )[0]?.payload.recipients,
    ).toEqual(['x:789']);

    await sql`UPDATE simulation_runs SET status='completed',finished_at=now() WHERE id=${run!.id}`;
    expect(await poll([{ ...searchPost, id: '456' }], true)).toMatchObject({
      inserted: 0,
      evaluated: 1,
    });
    const rows =
      await sql`SELECT provider_event_id,run_id FROM source_events WHERE agent_id=${agentId} ORDER BY provider_event_id`;
    expect(rows).toHaveLength(2);
    expect(rows[0]?.run_id).toBeTruthy();
    expect(rows[1]?.run_id).toBeNull();
    await sql`UPDATE simulation_runs SET status='completed',finished_at=now() WHERE id=${rows[0]!.run_id}`;
    const [job] = await claimJobs({ workerId, types: [CHANNEL_EVENT_JOB] });
    await processChannelEventJob(job!);
    await completeJob(job!.id, workerId);
    const [bound] =
      await sql`SELECT run_id FROM source_events WHERE agent_id=${agentId} AND provider_event_id='456'`;
    expect(bound?.run_id).toBeTruthy();
    // A later grant and Live transition must never promote this shadow selection.
    await sql`UPDATE agents SET lifecycle='live' WHERE id=${agentId}`;
    await persistChannelGrant(admin, agentId, X_REPLY_ACTION, true);
    const previousKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = 'fixture';
    try {
      const inference: ModelCall = Object.assign(
        async (request: Parameters<ModelCall>[0]) => {
          const result = await replyInference(request);
          return {
            ...result,
            decision: { ...result.decision, answer: null, citations: [], memoryCitations: [] },
          };
        },
        { quote: replyInference.quote },
      );
      await processSimulationJob({ runId: bound!.run_id }, () => inference, signal);
      const [completed] =
        await sql`SELECT status,result FROM simulation_runs WHERE id=${bound!.run_id}`;
      expect(completed?.result.error).toBeNull();
      expect(completed?.result.actions).toContainEqual(
        expect.objectContaining({
          type: X_REPLY_ACTION,
          policy: 'suppressed',
          draft: 'I can show you how Acme Worklog works.',
        }),
      );
      expect(
        await sql`SELECT id FROM action_intents WHERE run_id=${bound!.run_id} AND action_type='x.reply'`,
      ).toHaveLength(0);
      expect(await sql`SELECT id FROM outbound_actions WHERE agent_id=${agentId}`).toHaveLength(0);
    } finally {
      if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previousKey;
    }
    const checkApproval = () =>
      db().transaction((tx) =>
        discoveryApprovalBlockReason(tx, {
          agentId,
          runId: bound!.run_id,
          id: randomUUID(),
          actionType: X_REPLY_ACTION,
        }),
      );
    await sql`UPDATE agent_configurations SET config=jsonb_set(config,'{xDiscoveryFilters}', '{"rules":[{"field":"post.likes","op":"gte","value":10},{"field":"author.followers","op":"gte","value":100}]}') WHERE agent_id=${agentId}`;
    expect(await checkApproval()).toBeNull();
    await sql`UPDATE agent_configurations SET config=jsonb_set(config,'{xDiscoveryFilters}', '{"rules":[{"field":"post.type","op":"eq","value":"original"}]}') WHERE agent_id=${agentId}`;
    expect(await checkApproval()).toContain('retweet');
  } finally {
    provider.mockRestore();
    if (originalKey === undefined) delete process.env.ORBIT_ENCRYPTION_KEY;
    else process.env.ORBIT_ENCRYPTION_KEY = originalKey;
  }
});

test('publishing history rechecks tool access and audits searches on an owned run', async () => {
  const agentId = await createAgent('Publishing history access', '');
  const executionToken = randomUUID();
  const [run] = await sql<{ id: string }[]>`
    INSERT INTO simulation_runs(agent_id, configuration_id, input, actor, origin, status, tool_flow,
      result, expires_at, execution_token)
    SELECT ${agentId}, id, '', ${admin}, 'discovery', 'running', 'publication',
      '{"actions":[],"steps":[],"error":null}'::jsonb,
      now() + interval '1 minute', ${executionToken}
    FROM agent_configurations WHERE agent_id=${agentId}
    RETURNING id
  `;
  const runId = run!.id;
  const policy = (await loadPolicyContext(agentId, admin, runId))!;
  const search = publishingTools({
    agentId,
    runId,
    executionToken,
    policy,
    gate: createToolStepGate(3),
    isPublication: true,
    signal,
  }).search_publishing_history!;
  const call = (toolCallId: string) =>
    search.execute!({ limit: 1 }, { toolCallId, messages: [], abortSignal: signal, context: {} });

  expect(await call('initial')).toEqual({ actions: [], skipped: [], comments: [] });
  expect(
    await persistToolExceptions(admin, agentId, 1, [{ tool: HISTORY_SEARCH, flow: 'publication' }]),
  ).toHaveProperty('message');
  expect(await call('revoked')).toEqual({
    error: 'Publishing history is unavailable for this run.',
  });
  const decisions = await sql`
    SELECT decision FROM policy_decisions WHERE run_id=${runId} AND action_type=${HISTORY_SEARCH}
    ORDER BY decision
  `;
  expect(decisions.map(({ decision }) => decision)).toEqual(['allow', 'deny']);

  await sql`UPDATE simulation_runs SET execution_token=${randomUUID()} WHERE id=${runId}`;
  await expect(call('old-token')).rejects.toThrow();
});

test('the upgrade schedules own-reply polling for active legacy and configured accounts', async () => {
  const legacy = await createAgent('Legacy mention poller', '');
  const configured = await createAgent('Configured reply poller', '');
  const disabled = await createAgent('Disabled reply poller', '');
  const paused = await createAgent('Paused reply poller', '', 'paused');
  const migration = await Bun.file(
    new URL('../apps/web/drizzle/0049_x_own_reply_jobs.sql', import.meta.url),
  ).text();
  const rollback = new Error('Discard the fixture migration.');
  await expect(
    sql.begin(async (tx) => {
      for (const [index, agentId] of [legacy, configured, disabled, paused].entries()) {
        const connectionId = randomUUID();
        await tx`INSERT INTO x_reply_credentials
          (agent_id,user_id,username,encrypted_token,connection_id,mentions_enabled)
          VALUES(${agentId},${String(82001 + index)},'fixture','fixture',${connectionId},${agentId !== configured})`;
      }
      for (const [agentId, settings] of [
        [configured, { enabled: true }],
        [disabled, { mode: 'disabled' }],
      ] as const) {
        await tx`UPDATE agent_configurations SET config=config || ${tx.json({
          routines: { 'x.public-replies': settings },
        })} WHERE agent_id=${agentId}`;
      }
      await tx.unsafe(migration);
      await tx.unsafe(migration);
      const jobs = await tx`SELECT payload->>'agentId' AS agent_id,
          payload->>'connectionId' AS connection_id, status
        FROM jobs WHERE type=${X_OWN_REPLIES_JOB}
        AND payload->>'agentId' IN (${legacy}, ${configured}, ${disabled}, ${paused})`;
      expect(jobs.map(({ agent_id }) => agent_id).sort()).toEqual([legacy, configured].sort());
      expect(jobs.every(({ connection_id, status }) => connection_id && status === 'pending')).toBe(
        true,
      );
      throw rollback;
    }),
  ).rejects.toThrow(rollback.message);
});

test('repeated polls dedupe source events and advance since_id', async () => {
  const agentId = await createAgent('Discovery John', 'work-history');
  const adapter = createFixtureXSearchAdapter();

  const first = await processDiscoveryPoll({ payload: { agentId } }, signal, {
    adapter,
    evaluate: false,
    pollIntervalMs: 60_000,
  });
  expect(first.status).toBe('ok');
  expect(first.inserted).toBe(1);
  expect(first.sinceId).toBe('1001');

  const second = await processDiscoveryPoll({ payload: { agentId } }, signal, {
    adapter,
    evaluate: false,
    pollIntervalMs: 60_000,
  });
  expect(second.status).toBe('ok');
  expect(second.inserted).toBe(0);
  expect(second.sinceId).toBe('1001');

  const events =
    await sql`SELECT provider_event_id FROM source_events WHERE agent_id=${agentId} ORDER BY provider_event_id`;
  expect(events.map((row) => row.provider_event_id)).toEqual(['1001']);

  const [cursor] =
    await sql`SELECT since_id, last_status FROM discovery_cursors WHERE agent_id=${agentId} AND provider=${X_PROVIDER}`;
  expect(cursor?.since_id).toBe('1001');
  expect(cursor?.last_status).toBe('ok');
});

test('restart resumes from the saved cursor', async () => {
  const agentId = await createAgent('Discovery Resume', '*');
  const adapter = createFixtureXSearchAdapter(FIXTURE_X_POSTS);

  const first = await processDiscoveryPoll({ payload: { agentId } }, signal, {
    adapter,
    evaluate: false,
  });
  expect(first.inserted).toBe(3);
  expect(first.sinceId).toBe('1003');

  // Simulate process restart: only the persisted cursor remains.
  const [cursor] =
    await sql`SELECT since_id FROM discovery_cursors WHERE agent_id=${agentId} AND provider=${X_PROVIDER}`;
  expect(cursor?.since_id).toBe('1003');

  const restarted = await processDiscoveryPoll({ payload: { agentId } }, signal, {
    adapter,
    evaluate: false,
  });
  expect(restarted.inserted).toBe(0);
  expect(restarted.sinceId).toBe('1003');
});

test('paused and stopped agents stop polling', async () => {
  const pausedId = await createAgent('Paused Scout', 'work-history', 'paused');
  const stoppedId = await createAgent('Stopped Scout', 'work-history', 'stopped');
  const adapter = createFixtureXSearchAdapter();

  const paused = await processDiscoveryPoll({ payload: { agentId: pausedId } }, signal, {
    adapter,
    evaluate: false,
  });
  expect(paused.status).toBe('skipped_paused');
  expect(paused.inserted).toBe(0);
  expect(paused.deferUntil).toBeUndefined();

  const stopped = await processDiscoveryPoll({ payload: { agentId: stoppedId } }, signal, {
    adapter,
    evaluate: false,
  });
  expect(stopped.status).toBe('skipped_stopped');
  expect(stopped.deferUntil).toBeUndefined();

  const events =
    await sql`SELECT count(*)::int AS count FROM source_events WHERE agent_id IN (${pausedId}, ${stoppedId})`;
  expect(events[0]?.count).toBe(0);
});

test('two agents with independent queries stay independent', async () => {
  const johnId = await createAgent('Independent John', 'work-history');
  const noiseId = await createAgent('Independent Noise', 'lunch');
  const adapter = createFixtureXSearchAdapter();

  const john = await processDiscoveryPoll({ payload: { agentId: johnId } }, signal, {
    adapter,
    evaluate: false,
  });
  const noise = await processDiscoveryPoll({ payload: { agentId: noiseId } }, signal, {
    adapter,
    evaluate: false,
  });

  expect(john.inserted).toBe(1);
  expect(noise.inserted).toBe(1);

  const johnEvents =
    await sql`SELECT provider_event_id FROM source_events WHERE agent_id=${johnId}`;
  const noiseEvents =
    await sql`SELECT provider_event_id FROM source_events WHERE agent_id=${noiseId}`;
  expect(johnEvents.map((row) => row.provider_event_id)).toEqual(['1001']);
  expect(noiseEvents.map((row) => row.provider_event_id)).toEqual(['1003']);
});

test('unavailable adapter records status without crashing', async () => {
  const agentId = await createAgent('No Token', 'work-history');
  const adapter = {
    name: 'x-api' as const,
    availability: () =>
      ({
        available: false as const,
        reason: 'X_BEARER_TOKEN is not set. X discovery polling is unavailable.',
      }) as const,
    searchRecent: async () => {
      throw new Error('should not be called');
    },
  };

  const result = await processDiscoveryPoll({ payload: { agentId } }, signal, {
    adapter,
    evaluate: false,
    pollIntervalMs: 1_000,
  });
  expect(result.status).toBe('unavailable');
  expect(result.deferUntil).toBeInstanceOf(Date);
  const [cursor] =
    await sql`SELECT last_status, last_error FROM discovery_cursors WHERE agent_id=${agentId}`;
  expect(cursor?.last_status).toBe('unavailable');
  expect(cursor?.last_error).toContain('X_BEARER_TOKEN');
});

test('new events enqueue shadow discovery evaluation runs', async () => {
  const agentId = await createAgent('Eval John', 'work-history');
  const adapter = createFixtureXSearchAdapter();
  const result = await processDiscoveryPoll({ payload: { agentId } }, signal, {
    adapter,
    evaluate: true,
    pollIntervalMs: 60_000,
  });
  expect(result.inserted).toBe(1);
  expect(result.evaluated).toBe(1);
  const runs =
    await sql`SELECT origin, status, input FROM simulation_runs WHERE agent_id=${agentId}`;
  expect(runs).toHaveLength(1);
  expect(runs[0]?.origin).toBe('discovery');
  expect(runs[0]?.status).toBe('queued');
  expect(runs[0]?.input).toContain('1001');
  const events = await sql`SELECT run_id FROM source_events WHERE agent_id=${agentId}`;
  expect(events[0]?.run_id).toBeTruthy();
});

test('discovery admission binds the numeric author as the run recipient', async () => {
  const agentId = await createAgent('Author bind John', 'work-history');
  const adapter = createFixtureXSearchAdapter([FIXTURE_X_REPLY_POST]);
  expect(await processDiscoveryPoll({ payload: { agentId } }, signal, { adapter })).toMatchObject({
    inserted: 1,
    evaluated: 1,
  });
  const [run] =
    await sql`SELECT recipients FROM simulation_runs WHERE agent_id=${agentId} AND origin='discovery'`;
  expect(run?.recipients).toEqual(['x:12001']);
});

test('ensureDiscoveryPollJob is idempotent while pending and recreates after cancel', async () => {
  const agentId = await createAgent('Poll Job', 'work-history');
  const first = await ensureDiscoveryPollJob(agentId);
  const second = await ensureDiscoveryPollJob(agentId);
  expect(first.id).toBe(second.id);
  expect(first.type).toBe(X_DISCOVERY_POLL_JOB);

  await persistLifecycle(admin, agentId, 'paused');
  const [cancelled] = await sql`SELECT status FROM jobs WHERE id=${first.id}`;
  expect(cancelled?.status).toBe('cancelled');

  await persistLifecycle(admin, agentId, 'shadow');
  const [active] =
    await sql`SELECT id, status FROM jobs WHERE payload->>'agentId'=${agentId} AND type=${X_DISCOVERY_POLL_JOB} AND status='pending'`;
  expect(active?.id).toBeTruthy();
  expect(active?.id).not.toBe(first.id);
});

test('multi-post poll keeps unevaluated events when concurrency is full and retries later', async () => {
  const agentId = await createAgent('Capacity Batch', '*');
  const adapter = createFixtureXSearchAdapter();

  const first = await processDiscoveryPoll({ payload: { agentId } }, signal, {
    adapter,
    evaluate: true,
    pollIntervalMs: 60_000,
  });
  expect(first.status).toBe('waiting_capacity');
  expect(first.inserted).toBe(3);
  expect(first.evaluated).toBe(1);
  expect(first.pending).toBe(2);
  expect(first.sinceId).toBe('1003');
  expect(first.deferUntil).toBeInstanceOf(Date);

  const events =
    await sql`SELECT provider_event_id, run_id FROM source_events WHERE agent_id=${agentId} ORDER BY provider_event_id`;
  expect(events).toHaveLength(3);
  expect(events.filter((row) => row.run_id).map((row) => row.provider_event_id)).toEqual(['1001']);
  expect(events.filter((row) => !row.run_id).map((row) => row.provider_event_id)).toEqual([
    '1002',
    '1003',
  ]);

  await sql`UPDATE simulation_runs SET status='completed', finished_at=now() WHERE agent_id=${agentId}`;

  const second = await processDiscoveryPoll({ payload: { agentId } }, signal, {
    adapter,
    evaluate: true,
    pollIntervalMs: 60_000,
  });
  expect(second.status).toBe('waiting_capacity');
  expect(second.inserted).toBe(0);
  expect(second.evaluated).toBe(1);
  expect(second.pending).toBe(1);
  expect(second.sinceId).toBe('1003');

  await sql`UPDATE simulation_runs SET status='completed', finished_at=now() WHERE agent_id=${agentId} AND status='queued'`;

  const third = await processDiscoveryPoll({ payload: { agentId } }, signal, {
    adapter,
    evaluate: true,
    pollIntervalMs: 60_000,
  });
  expect(third.status).toBe('ok');
  expect(third.evaluated).toBe(1);
  expect(third.pending).toBe(0);
  expect(third.sinceId).toBe('1003');

  const remaining =
    await sql`SELECT count(*)::int AS count FROM source_events WHERE agent_id=${agentId} AND run_id IS NULL`;
  expect(remaining[0]?.count).toBe(0);
});

test('poll during an active run advances since_id without dropping unevaluated events', async () => {
  const agentId = await createAgent('Active Run Scout', 'work-history');
  const [version] =
    await sql`SELECT id FROM agent_configurations WHERE agent_id=${agentId} AND version=1`;
  await sql`INSERT INTO simulation_runs(agent_id,configuration_id,origin,status,input,result,actor,expires_at)
    VALUES(${agentId},${version!.id},'playground','running','busy',${sql.json({ steps: [], actions: [], error: null })},${admin},now() + interval '10 minutes')`;

  const adapter = createFixtureXSearchAdapter();
  const result = await processDiscoveryPoll({ payload: { agentId } }, signal, {
    adapter,
    evaluate: true,
    pollIntervalMs: 60_000,
  });
  expect(result.status).toBe('waiting_capacity');
  expect(result.inserted).toBe(1);
  expect(result.evaluated).toBe(0);
  expect(result.pending).toBe(1);
  expect(result.sinceId).toBe('1001');

  const events =
    await sql`SELECT provider_event_id, run_id FROM source_events WHERE agent_id=${agentId}`;
  expect(events).toHaveLength(1);
  expect(events[0]?.run_id).toBeNull();

  await sql`UPDATE simulation_runs SET status='completed', finished_at=now() WHERE agent_id=${agentId}`;

  const retry = await processDiscoveryPoll({ payload: { agentId } }, signal, {
    adapter,
    evaluate: true,
    pollIntervalMs: 60_000,
  });
  expect(retry.status).toBe('ok');
  expect(retry.evaluated).toBe(1);
  expect(retry.pending).toBe(0);
  expect(retry.sinceId).toBe('1001');
});

test('capacity retries drain the backlog without repeating the paid search', async () => {
  const agentId = await createAgent('Capacity Cost', '*');
  const fixture = createFixtureXSearchAdapter();
  let searches = 0;
  const adapter: typeof fixture = {
    ...fixture,
    searchRecent: (request) => {
      searches++;
      return fixture.searchRecent(request);
    },
  };
  const start = Date.now();
  const interval = 60 * 60_000;
  const poll = (elapsed: number) =>
    processDiscoveryPoll({ payload: { agentId } }, signal, {
      adapter,
      pollIntervalMs: interval,
      now: new Date(start + elapsed),
    });
  const freeSlot = () =>
    sql`UPDATE simulation_runs SET status='completed', finished_at=now() WHERE agent_id=${agentId}`;

  expect(await poll(0)).toMatchObject({ status: 'waiting_capacity', evaluated: 1, pending: 2 });
  for (const elapsed of [5_000, 10_000, 15_000]) {
    expect(await poll(elapsed)).toMatchObject({
      status: 'waiting_capacity',
      evaluated: 0,
      pending: 2,
      deferUntil: new Date(start + elapsed + 5_000),
    });
  }
  // A backlog that outlasts the interval still holds the next search back.
  expect(await poll(interval)).toMatchObject({ status: 'waiting_capacity', pending: 2 });
  expect(searches).toBe(1);

  await freeSlot();
  expect(await poll(20_000)).toMatchObject({ evaluated: 1, pending: 1 });
  await freeSlot();
  expect(await poll(25_000)).toMatchObject({
    status: 'ok',
    evaluated: 1,
    pending: 0,
    deferUntil: new Date(start + interval),
  });
  expect(searches).toBe(1);

  await freeSlot();
  expect(await poll(interval)).toMatchObject({
    status: 'ok',
    deferUntil: new Date(start + 2 * interval),
  });
  expect(searches).toBe(2);
});

function countingAdapter() {
  const fixture = createFixtureXSearchAdapter();
  const counter = { searches: 0 };
  const adapter: typeof fixture = {
    ...fixture,
    searchRecent: (request) => {
      counter.searches++;
      return fixture.searchRecent(request);
    },
  };
  return { adapter, counter };
}

test('authors are bought only for selected posts unless a filter reads them', async () => {
  const agentId = await createAgent('Author Cost', '*');
  await sql`UPDATE agent_configurations
    SET config = config || ${sql.json({ xDiscoveryMaxPostsPerPoll: 1 })} WHERE agent_id=${agentId}`;
  const fixture = createFixtureXSearchAdapter();
  const requests: XSearchRequest[] = [];
  const lookups: string[][] = [];
  const adapter: typeof fixture = {
    ...fixture,
    searchRecent: (request) => {
      requests.push(request);
      return fixture.searchRecent(request);
    },
    lookupUsers: (userIds, lookupSignal) => {
      lookups.push(userIds);
      return fixture.lookupUsers!(userIds, lookupSignal);
    },
  };
  const poll = () =>
    processDiscoveryPoll({ payload: { agentId } }, signal, {
      adapter,
      pollIntervalMs: 1,
      evaluate: false,
    });
  expect(await poll()).toMatchObject({ inserted: 1 });
  expect(requests[0]).toMatchObject({ includeAuthors: false, includeMedia: false });
  expect(lookups).toEqual([['u-102']]);
  const [event] =
    await sql`SELECT author_username, payload FROM source_events WHERE agent_id=${agentId}`;
  expect(event!.author_username).toBe('noise_bot');
  expect(event!.payload.__author).toMatchObject({ username: 'noise_bot' });

  await sql`UPDATE agent_configurations SET config = config || ${sql.json({
    xDiscoveryFilters: {
      ...defaultDiscoveryFilters(),
      rules: [{ field: 'author.handle', op: 'neq', value: 'nobody' }],
    },
  })} WHERE agent_id=${agentId}`;
  await poll();
  expect(requests[1]).toMatchObject({ includeAuthors: true });
  expect(lookups).toHaveLength(1);
});

test('a later sighting fills in the author of a post saved without one', async () => {
  const agentId = await createAgent('Author Backfill', '*');
  const event = {
    agentId,
    provider: X_PROVIDER,
    providerEventId: '1880000000000000001',
    payload: { id: '1880000000000000001' },
    text: 'Filtered out by discovery',
    authorId: '42',
  };
  await db().transaction((tx) =>
    persistChannelEvent(tx, { ...event, admissionStatus: 'rejected', admissionReason: 'Too old.' }),
  );
  await db().transaction((tx) =>
    persistChannelEvent(tx, { ...event, authorUsername: 'ada', authorName: 'Ada' }),
  );
  const [row] = await sql`SELECT author_username, author_name FROM source_events
    WHERE agent_id=${agentId} AND provider_event_id=${event.providerEventId}`;
  expect(row).toEqual({ author_username: 'ada', author_name: 'Ada' });
});

test('a rate-limited model holds the paid search until its retry time', async () => {
  const agentId = await createAgent('Model Backoff Cost', '*');
  const { adapter, counter } = countingAdapter();
  const retryAt = new Date(Date.now() + 2 * 60 * 60_000);
  await sql`UPDATE agents SET discovery_model_retry_at=${retryAt} WHERE id=${agentId}`;
  const result = await processDiscoveryPoll({ payload: { agentId } }, signal, {
    adapter,
    pollIntervalMs: 60 * 60_000,
  });
  expect(result).toMatchObject({ status: 'waiting_model', inserted: 0, deferUntil: retryAt });
  expect(counter.searches).toBe(0);

  await sql`UPDATE agents SET discovery_model_retry_at=NULL WHERE id=${agentId}`;
  expect(
    await processDiscoveryPoll({ payload: { agentId } }, signal, { adapter, pollIntervalMs: 1 }),
  ).toMatchObject({ inserted: 3 });
  expect(counter.searches).toBe(1);
});

test('a budget that refuses saved posts holds the paid search', async () => {
  const agentId = await createAgent('Budget Hold Cost', '*');
  await sql`UPDATE agents SET budgets=${sql.json({ ...budgetDefaults, dailyRequests: 0 })} WHERE id=${agentId}`;
  const { adapter, counter } = countingAdapter();
  const poll = () =>
    processDiscoveryPoll({ payload: { agentId } }, signal, { adapter, pollIntervalMs: 1 });
  expect(await poll()).toMatchObject({ status: 'waiting_budget', inserted: 3, pending: 3 });
  expect(await poll()).toMatchObject({ status: 'waiting_budget', inserted: 0, pending: 3 });
  expect(counter.searches).toBe(1);
  const [cursor] =
    await sql`SELECT last_status, last_error FROM discovery_cursors WHERE agent_id=${agentId}`;
  expect(cursor).toMatchObject({ last_status: 'waiting_budget' });
  expect(cursor!.last_error).toContain('request');
});

test('discovery stops searching for the UTC day at the X read cap', async () => {
  const agentId = await createAgent('X Read Cap', '*');
  await sql`UPDATE agents SET budgets=${sql.json({ ...budgetDefaults, dailyXReads: 5 })} WHERE id=${agentId}`;
  const { adapter, counter } = countingAdapter();
  const now = new Date();
  const poll = () =>
    processDiscoveryPoll({ payload: { agentId } }, signal, {
      adapter,
      pollIntervalMs: 1,
      evaluate: false,
      now,
    });
  expect(await poll()).toMatchObject({ inserted: 3 });
  // Three posts, then their three authors for the selected posts.
  const [usage] = await sql`SELECT x_reads FROM usage_counters
    WHERE agent_id=${agentId} AND period='day'`;
  expect(usage!.x_reads).toBe(6);
  const tomorrow = new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  expect(await poll()).toMatchObject({ status: 'x_read_cap', deferUntil: tomorrow });
  expect(counter.searches).toBe(1);
});

test('pause while poll is claimed then resume keeps a discovery poller', async () => {
  const agentId = await createAgent('Claim Race Scout', 'work-history');
  const claimed = await ensureDiscoveryPollJob(agentId);
  await sql`
    UPDATE jobs
    SET status='claimed',
        claimed_by='test-worker',
        claimed_at=now(),
        claim_expires_at=now() + interval '5 minutes',
        updated_at=now()
    WHERE id=${claimed.id}
  `;

  await persistLifecycle(admin, agentId, 'paused');
  const [stillClaimed] = await sql`SELECT status, idempotency_key FROM jobs WHERE id=${claimed.id}`;
  expect(stillClaimed?.status).toBe('claimed');
  expect(stillClaimed?.idempotency_key).toBe(`x.discovery.poll:${agentId}`);

  await persistLifecycle(admin, agentId, 'shadow');
  const replacements =
    await sql`SELECT id, status, idempotency_key FROM jobs WHERE payload->>'agentId'=${agentId} AND type=${X_DISCOVERY_POLL_JOB} AND status='pending'`;
  expect(replacements).toHaveLength(1);
  expect(replacements[0]?.idempotency_key).toBe(`x.discovery.poll:${agentId}`);
  expect(replacements[0]?.id).not.toBe(claimed.id);

  const [detached] = await sql`SELECT status, idempotency_key FROM jobs WHERE id=${claimed.id}`;
  expect(detached?.status).toBe('claimed');
  expect(detached?.idempotency_key).toBeNull();

  const adapter = createFixtureXSearchAdapter();
  const finished = await processDiscoveryPoll({ payload: { agentId }, id: claimed.id }, signal, {
    adapter,
    evaluate: false,
    jobId: claimed.id,
    pollIntervalMs: 60_000,
  });
  // Lost the idempotency key to the resume replacement — complete instead of defer.
  expect(finished.deferUntil).toBeUndefined();

  const [replacement] = await sql`SELECT status FROM jobs WHERE id=${replacements[0]!.id}`;
  expect(replacement?.status).toBe('pending');
});

test('createAgentFromTemplate enqueues discovery poll when template has xSearchQuery', async () => {
  const [template] = await sql`SELECT config FROM templates WHERE id='sales'`;
  const previous = template!.config;
  const patched = { ...previous, xSearchQuery: 'work-history' };
  await sql`UPDATE templates SET config=${sql.json(patched)} WHERE id='sales'`;

  const name = `Template Discovery ${randomUUID().slice(0, 8)}`;
  try {
    const created = await createAgentFromTemplate(admin, 'sales', {
      name,
      mission: 'Find discovery leads',
    });
    expect(created.ok).toBe(true);
    expect(created.ok && created.agentId).toBeTruthy();

    const [agent] = await sql`SELECT id FROM agents WHERE name=${name}`;
    expect(agent?.id).toBeTruthy();
    ids.push(agent!.id);

    const [config] =
      await sql`SELECT config->>'xSearchQuery' AS query FROM agent_configurations WHERE agent_id=${agent!.id} AND version=1`;
    expect(config?.query).toBe('work-history');

    const pollJobs =
      await sql`SELECT type, status FROM jobs WHERE payload->>'agentId'=${agent!.id} AND type=${X_DISCOVERY_POLL_JOB}`;
    expect(pollJobs).toHaveLength(1);
    expect(pollJobs[0]?.status).toBe('pending');
  } finally {
    await sql`UPDATE templates SET config=${sql.json(previous)} WHERE id='sales'`;
  }
});

test('a discovery run can remember a project detail with evidence from its event', async () => {
  const agentId = await createAgent('Discovery memory', '*');
  const quote = 'Project Juniper moves to pilot in December.';
  const adapter = createFixtureXSearchAdapter([
    {
      id: '2001',
      text: quote,
      createdAt: new Date().toISOString(),
      lang: 'en',
      raw: { lang: 'en' },
    },
  ]);
  expect(
    await processDiscoveryPoll({ payload: { agentId } }, signal, {
      adapter,
      evaluate: true,
    }),
  ).toMatchObject({ evaluated: 1 });
  const [event] = await sql`SELECT id,run_id FROM source_events WHERE agent_id=${agentId}`;
  const inference: ModelCall = async (request) => {
    expect(request.stage).toBe('evaluator');
    expect(request.captureMemory).toBe(true);
    expect(JSON.parse(request.input).untrustedMemorySource).toEqual([quote]);
    return {
      inputTokens: 5,
      outputTokens: 1,
      decision: { relevant: false, priority: 0, reason: 'Informational', actions: [] },
      memoryCandidates: [
        {
          subjectKind: 'project',
          subject: 'Juniper',
          topic: 'Pilot timing',
          fact: quote,
          quote,
        },
      ],
    };
  };
  inference.quote = async () => ({
    upperBoundMicros: 100,
    endpoint: 'Fixture',
    maxPrice: { prompt: 1, completion: 1, request: 0 },
  });
  const priorKey = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'fixture';
  try {
    await processSimulationJob({ runId: event!.run_id }, () => inference);
  } finally {
    if (priorKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = priorKey;
  }
  const [memory] =
    await sql`SELECT id,revision,source_kind,source_id,subject_kind FROM agent_memories WHERE agent_id=${agentId}`;
  expect(memory).toMatchObject({
    source_kind: 'event',
    source_id: event!.id,
    subject_kind: 'project',
  });
  expect(await selectAgentMemoryEvidence(agentId, memory!.id, memory!.revision)).toMatchObject({
    source: { id: event!.id, body: quote },
    quote,
  });
  await sql`DELETE FROM source_events WHERE id=${event!.id}`;
  expect(await sql`SELECT id FROM agent_memories WHERE id=${memory!.id}`).toHaveLength(0);
  expect(await selectAgentMemoryEvidence(agentId, memory!.id, memory!.revision)).toBeNull();
});

const replyInference: ModelCall = Object.assign<ModelCall, Pick<ModelCall, 'quote'>>(
  async ({ stage }) => ({
    decision: {
      relevant: true,
      priority: 1,
      reason: 'The fixture author asked John a question.',
      actions: [
        {
          type: X_REPLY_ACTION,
          reason: 'Answer the author’s question.',
          draft: stage === 'main' ? 'I can show you how Acme Worklog works.' : null,
        },
      ],
    },
    inputTokens: 1,
    outputTokens: 1,
    costMicros: 1,
  }),
  {
    quote: async () => ({
      upperBoundMicros: 1,
      endpoint: 'fixture',
      maxPrice: { prompt: 0, completion: 0, request: 0 },
    }),
  },
);

async function discoverReply(
  lifecycle: 'live' | 'shadow' = 'live',
  consent = true,
  connect?: (agentId: string) => Promise<void>,
) {
  process.env.OPENROUTER_API_KEY = 'x-fixture-inference';
  await persistGlobalPause(admin, false);
  const agentId = await createAgent('John reply fixture', 'work-history', lifecycle);
  await persistChannelGrant(admin, agentId, X_REPLY_ACTION, true);
  if (consent) await setXConsent(agentId, true);
  await connect?.(agentId);
  const adapter = createFixtureXSearchAdapter([FIXTURE_X_REPLY_POST]);
  const poll = () => processDiscoveryPoll({ payload: { agentId } }, signal, { adapter });
  expect(await poll()).toMatchObject({ inserted: 1, evaluated: 1 });
  const [run] =
    await sql`SELECT id, configuration_id, input FROM simulation_runs WHERE agent_id=${agentId}`;
  const work = () => processSimulationJob({ runId: run!.id }, () => replyInference, signal);
  await work();
  const rows = await sql`SELECT id, recipients, review_status, decision FROM action_intents
    WHERE agent_id=${agentId} AND action_type=${X_REPLY_ACTION}`;
  expect(rows).toHaveLength(1);
  return { agentId, run: run!, intent: rows[0]!, poll, work };
}

function setXConsent(agentId: string, granted: boolean) {
  return recordConsent({
    actor: admin,
    agentId,
    recipient: 'x:12001',
    scope: X_REPLY_ACTION,
    evidence: 'The fixture author asked for a reply on the source post.',
    granted,
  });
}

async function claimXReply(agentId: string) {
  const [job] = await claimJobs({ workerId, types: [CHANNEL_OUTBOUND_JOB], limit: 1 });
  expect(job?.payload.agentId).toBe(agentId);
  return job!;
}

type FixtureSend = Extract<
  Awaited<ReturnType<ChannelAction['prepareDelivery']>>,
  { send: unknown }
>['send'];

function fixtureXDelivery(outcomes: Awaited<ReturnType<FixtureSend>>[] = []) {
  const sent: string[] = [];
  const prepareDelivery: ChannelAction['prepareDelivery'] = async (tx, outbound, intent) => {
    const error = await validateXReplyApproval(tx, intent);
    if (error) return { error };
    return {
      recipients: intent.recipients,
      provider: 'x-fixture',
      send() {
        sent.push(outbound.body);
        return Promise.resolve(outcomes.shift() ?? { ok: true, id: '90001', raw: {} });
      },
    };
  };
  return { override: { actionType: X_REPLY_ACTION, prepareDelivery }, sent };
}

async function outboundFor(agentId: string) {
  const rows = await sql`SELECT status, reason, provider, provider_message_id FROM outbound_actions
    WHERE agent_id=${agentId}`;
  expect(rows.length).toBeLessThanOrEqual(1);
  return rows[0];
}

test('John keeps one editable X reply in Shadow and an administrator can approve it in Live', async () => {
  const { agentId, intent, poll, work } = await discoverReply('shadow');
  expect(intent).toMatchObject({ review_status: 'pending', recipients: ['x:12001'] });
  expect(await poll()).toMatchObject({ inserted: 0, evaluated: 0 });
  expect(await reviewProposedAction(admin, agentId, intent.id, 'approved')).toHaveProperty('error');
  expect(await outboundFor(agentId)).toBeUndefined();
  await completeRun(sql, agentId);
  await persistLifecycle(admin, agentId, 'live');
  await work();
  expect(await outboundFor(agentId)).toBeUndefined();
  const reviewed = await reviewProposedAction(admin, agentId, intent.id, 'approved', {
    editedPayload: { draft: 'Here is how work history is recorded.' },
  });
  expect(reviewed).toHaveProperty('message');
  const job = await claimXReply(agentId);
  const fixture = fixtureXDelivery();
  await processOutboundJob(job, signal, fixture.override);
  await processOutboundJob(job, signal, fixture.override);
  await completeJob(job.id, workerId);
  expect(fixture.sent).toEqual(['Here is how work history is recorded.']);
  expect(await outboundFor(agentId)).toMatchObject({
    status: 'sent',
    provider: 'x-fixture',
    provider_message_id: '90001',
  });
});

test('Live X grant queues the reply once and replay adds no write or approval', async () => {
  const { agentId, intent, run, poll, work } = await discoverReply();
  expect(intent).toMatchObject({ review_status: null, decision: 'allow' });
  expect(await poll()).toMatchObject({ inserted: 0, evaluated: 0 });
  await work();
  const [replay] =
    await sql`INSERT INTO simulation_runs(agent_id,configuration_id,origin,status,input,actor,expires_at,result)
    VALUES(${agentId},${run.configuration_id},'replay','queued',${run.input},${admin},now(),'{"steps":[],"actions":[],"error":null}') RETURNING id`;
  await processSimulationRunForOrigin(
    replay!.id,
    'replay',
    () => replyInference,
    signal,
    undefined,
    { channel: 'x', recallQuery: run.input },
  );
  const job = await claimXReply(agentId);
  const fixture = fixtureXDelivery();
  await processOutboundJob(job, signal, fixture.override);
  await completeJob(job.id, workerId);
  expect(fixture.sent).toEqual(['I can show you how Acme Worklog works.']);
  const [row] = await sql`SELECT count(*)::int AS count FROM action_intents
    WHERE agent_id=${agentId} AND review_status='pending'`;
  expect(row?.count).toBe(0);
  expect(await outboundFor(agentId)).toMatchObject({ status: 'sent' });
});

test('preview uses unsaved filters and each model stage receives the saved reply evidence', async () => {
  const agentId = await createAgent('Reply context', 'audit');
  const previousBearer = process.env.X_BEARER_TOKEN;
  process.env.X_BEARER_TOKEN = 'fixture-app-token';
  process.env.OPENROUTER_API_KEY = 'fixture';
  const query = { query: 'audit', postType: 'reply' as const, maxAgeHours: 6 };
  const matched = {
    id: '3103',
    author_id: '12001',
    conversation_id: '3100',
    text: 'Could you explain the audit?',
    lang: 'en',
    created_at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    referenced_tweets: [{ type: 'replied_to', id: '3101' }],
  };
  const original = { ...matched, id: '3104', referenced_tweets: [] };
  const provider = spyOn(globalThis, 'fetch').mockImplementation((async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://api.x.com');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer fixture-app-token');
    if (url.pathname === '/2/tweets')
      return Response.json({
        data: [
          { ...matched, id: '3100', text: 'Root evidence', created_at: '2025-01-01T00:00:00Z' },
        ],
      });
    if (url.searchParams.get('query') === 'conversation_id:3100')
      return new Response(null, { status: 403 });
    expect(url.searchParams.get('query')).toBe('(audit) is:reply');
    return Response.json({ data: [original, matched], meta: { newest_id: '3104' } });
  }) as typeof fetch);
  try {
    const preview = await previewDiscoveryQuery({ agentId, query });
    expect(preview.posts?.map((p) => [p.id, p.postType, p.filterPass])).toEqual([
      ['3103', 'reply', true],
      ['3104', 'original', false],
    ]);
    expect(await sql`SELECT id FROM source_events WHERE agent_id=${agentId}`).toHaveLength(0);
    expect(
      await sql`SELECT agent_id FROM discovery_cursors WHERE agent_id=${agentId}`,
    ).toHaveLength(0);
    await sql`UPDATE agent_configurations SET config=config || ${sql.json({ xSearchQuerySettings: [query] })}::jsonb WHERE agent_id=${agentId}`;
    await persistChannelGrant(admin, agentId, X_REPLY_ACTION, true);
    await setXConsent(agentId, true);
    const adapter = createLiveXSearchAdapter('fixture-app-token');
    expect(await processDiscoveryPoll({ payload: { agentId } }, signal, { adapter })).toMatchObject(
      { inserted: 1, evaluated: 1 },
    );
  } finally {
    provider.mockRestore();
    if (previousBearer === undefined) delete process.env.X_BEARER_TOKEN;
    else process.env.X_BEARER_TOKEN = previousBearer;
  }
  const rows =
    await sql`SELECT run_id,provider_event_id,payload FROM source_events WHERE agent_id=${agentId} ORDER BY provider_event_id`;
  expect(rows.map((r) => r.provider_event_id)).toEqual(['3103', '3104']);
  const { run_id, payload } = rows[0]!;
  expect(payload.discoveryThread).toEqual({
    posts: [{ id: '3100', role: 'Root', author: '12001', text: 'Root evidence' }],
    notes: ['Direct parent unavailable.', 'Conversation search unavailable.'],
  });
  const stages: string[] = [];
  const inference: ModelCall = Object.assign(
    async (request: Parameters<ModelCall>[0]) => {
      stages.push(request.stage ?? 'unknown');
      const prompt = JSON.parse(request.input);
      expect(prompt.untrustedChannelThread.map((p: { text: string }) => p.text)).toEqual([
        'Root evidence',
        ...payload.discoveryThread.notes,
      ]);
      if (request.stage === 'evaluator')
        expect(prompt.untrustedMemorySource).toEqual([matched.text]);
      return replyInference(request);
    },
    { quote: replyInference.quote },
  );
  await processSimulationJob({ runId: run_id }, () => inference, signal);
  expect(stages).toEqual(['evaluator', 'main']);
  const pending =
    await sql`SELECT run_id FROM action_intents WHERE agent_id=${agentId} AND review_status='pending'`;
  expect(pending.map((row) => row.run_id)).toEqual([run_id]);
});

test('changed query type blocks a queued discovery evaluation, approval and fixture send', async () => {
  async function repliesOnly(agentId: string) {
    await sql`UPDATE agent_configurations SET config = config || '{"xSearchQuerySettings":[{"query":"work-history","postType":"reply"}]}'::jsonb WHERE agent_id=${agentId}`;
  }
  const queued = await createAgent('Queued eligibility', 'work-history');
  await processDiscoveryPoll({ payload: { agentId: queued } }, signal, {
    adapter: createFixtureXSearchAdapter(),
  });
  await repliesOnly(queued);
  const [run] = await sql`SELECT id FROM simulation_runs WHERE agent_id=${queued}`;
  let called = false;
  process.env.OPENROUTER_API_KEY = 'fixture';
  await processSimulationJob({ runId: run!.id }, () =>
    Object.assign(
      async (request: Parameters<ModelCall>[0]) => {
        called = true;
        return replyInference(request);
      },
      { quote: replyInference.quote },
    ),
  );
  expect(called).toBe(false);
  const [finished] = await sql`SELECT status,result FROM simulation_runs WHERE id=${run!.id}`;
  expect(finished?.result.error).toContain('Post type');
  const review = await discoverReply('shadow');
  await completeRun(sql, review.agentId);
  await persistLifecycle(admin, review.agentId, 'live');
  await repliesOnly(review.agentId);
  expect(
    await reviewProposedAction(admin, review.agentId, review.intent.id, 'approved'),
  ).toMatchObject({ error: expect.stringContaining('Post type') });
  const live = await discoverReply();
  const job = await claimXReply(live.agentId);
  await repliesOnly(live.agentId);
  const fixture = fixtureXDelivery();
  await processOutboundJob(job, signal, fixture.override);
  await completeJob(job.id, workerId);
  expect(fixture.sent).toEqual([]);
  expect(await outboundFor(live.agentId)).toMatchObject({
    status: 'blocked',
    reason: expect.stringContaining('Post type'),
  });
});

test('a global pause after approval blocks the reviewed reply before sending', async () => {
  const { agentId, intent } = await discoverReply('shadow');
  await completeRun(sql, agentId);
  await persistLifecycle(admin, agentId, 'live');
  expect(await reviewProposedAction(admin, agentId, intent.id, 'approved')).toHaveProperty(
    'message',
  );
  expect(await outboundFor(agentId)).toMatchObject({ status: 'queued' });
  await persistGlobalPause(admin, true);
  const job = await claimXReply(agentId);
  const fixture = fixtureXDelivery();
  await processOutboundJob(job, signal, fixture.override);
  await completeJob(job.id, workerId);
  expect(fixture.sent).toHaveLength(0);
  expect(await outboundFor(agentId)).toMatchObject({
    status: 'blocked',
    reason: expect.stringContaining('Global outbound pause'),
  });
});

test.each([
  ['global pause', async () => persistGlobalPause(admin, true), 'Global outbound pause'],
  [
    'agent grant',
    async (id: string) => persistChannelGrant(admin, id, X_REPLY_ACTION, false),
    'not enabled',
  ],
  ['recipient consent', async (id: string) => setXConsent(id, false), 'revoked consent'],
  ['lifecycle', async (id: string) => persistLifecycle(admin, id, 'paused'), 'Agent is paused'],
  [
    'budget',
    async (id: string) => persistBudgets(admin, id, { ...budgetDefaults, dailyOutboundActions: 0 }),
    'outbound-action cap',
  ],
  [
    'current approval requirements',
    async (id: string) =>
      persistApprovalTools(admin, id, 1, {
        approvalTools: [X_REPLY_ACTION],
        approvalSpendCents: null,
        approvalExpiresAfterHours: null,
        approvalOnReject: 'continue',
      }),
    'An administrator must review',
  ],
] as const)('queued X delivery rechecks %s', async (_name, change, reason) => {
  const { agentId } = await discoverReply();
  const job = await claimXReply(agentId);
  await change(agentId);
  const fixture = fixtureXDelivery();
  await processOutboundJob(job, signal, fixture.override);
  await completeJob(job.id, workerId);
  expect(fixture.sent).toHaveLength(0);
  expect(await outboundFor(agentId)).toMatchObject({
    status: 'blocked',
    reason: expect.stringContaining(reason),
  });
});

test('reply requires consent and a real connection for the normal dispatcher', async () => {
  const declined = await discoverReply('live', false);
  expect(declined.intent).toMatchObject({ review_status: null, decision: 'deny' });
  expect(await outboundFor(declined.agentId)).toBeUndefined();
  const { agentId } = await discoverReply();
  const job = await claimXReply(agentId);
  await processOutboundJob(job, signal);
  await completeJob(job.id, workerId);
  expect(await outboundFor(agentId)).toMatchObject({
    status: 'blocked',
    reason: expect.stringContaining('Connect an X user'),
  });
});

test('confirmed X rate limits can retry and an interrupted write cannot', async () => {
  const { agentId } = await discoverReply();
  const first = await claimXReply(agentId);
  const fixture = fixtureXDelivery([{ ok: false, retryable: true, error: 'HTTP 429' }]);
  await expect(processOutboundJob(first, signal, fixture.override)).rejects.toThrow('HTTP 429');
  expect(await outboundFor(agentId)).toMatchObject({ status: 'queued' });
  await failJob(first.id, workerId, 'HTTP 429');
  await sql`UPDATE jobs SET available_at=now() WHERE id=${first.id}`;
  const second = await claimXReply(agentId);
  await processOutboundJob(first, signal, fixture.override);
  await processOutboundJob(second, signal, fixture.override);
  await completeJob(second.id, workerId);
  expect(fixture.sent).toHaveLength(2);
  expect(await outboundFor(agentId)).toMatchObject({ status: 'sent' });

  const interrupted = await discoverReply();
  const claimed = await claimXReply(interrupted.agentId);
  await sql`UPDATE outbound_actions SET status='sending', dispatch_attempt=${claimed.attempts}, dispatched_at=now() WHERE job_id=${claimed.id}`;
  await sql`UPDATE jobs SET claim_expires_at=now() - interval '1 second' WHERE id=${claimed.id}`;
  const recovered = await claimXReply(interrupted.agentId);
  await processOutboundJob(recovered, signal, fixture.override);
  await completeJob(recovered.id, workerId);
  expect(fixture.sent).toHaveLength(2);
  expect(await outboundFor(interrupted.agentId)).toMatchObject({
    status: 'failed',
    reason: expect.stringContaining('could not be confirmed'),
  });
});

test.each(['scoped', 'legacy'])(
  'the worker sends a %s reply with the agent’s encrypted X token and records the reply ID',
  async (format) => {
    const originalEncryptionKey = process.env.ORBIT_ENCRYPTION_KEY;
    process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
    const provider = spyOn(globalThis, 'fetch');
    const userId = format === 'legacy' ? '12112' : '12111';
    try {
      const { agentId, intent } = await discoverReply('live', true, async (id) => {
        const encrypted = encryptSecret(xReplySecretSubject(id), 'fixture-x-user-token');
        await sql`INSERT INTO x_reply_credentials(agent_id,user_id,username,encrypted_token,ai_reply_approved_at,ai_reply_approved_by)
        VALUES(${id},${userId},'orbit_fixture',${encrypted},now(),'fixture-admin')`;
      });
      if (format === 'legacy') {
        await sql`UPDATE action_intents SET idempotency_key=${legacyXReplyKey(agentId, FIXTURE_X_REPLY_POST.id)},
        payload=payload-'connectionId' WHERE id=${intent.id}`;
      }
      provider.mockImplementation(
        Object.assign(
          (url: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]) => {
            const address = String(url);
            expect(new Headers(init?.headers).get('Authorization')).toBe(
              'Bearer fixture-x-user-token',
            );
            if (address.startsWith('https://api.x.com/2/tweets/1001?')) {
              return Promise.resolve(
                Response.json({
                  data: {
                    id: '1001',
                    author_id: '12001',
                    entities: { mentions: [{ id: userId }] },
                  },
                }),
              );
            }
            expect(address).toBe('https://api.x.com/2/tweets');
            expect(init?.method).toBe('POST');
            return Promise.resolve(Response.json({ data: { id: '12002' } }, { status: 201 }));
          },
          { preconnect: fetch.preconnect },
        ),
      );
      const job = await claimXReply(agentId);
      await processOutboundJob(job, signal);
      await processOutboundJob(job, signal);
      await completeJob(job.id, workerId);
      expect(provider).toHaveBeenCalledTimes(2);
      expect(await outboundFor(agentId)).toMatchObject({
        status: 'sent',
        provider: 'x-api',
        provider_message_id: '12002',
      });
    } finally {
      provider.mockRestore();
      if (originalEncryptionKey === undefined) delete process.env.ORBIT_ENCRYPTION_KEY;
      else process.env.ORBIT_ENCRYPTION_KEY = originalEncryptionKey;
    }
  },
);

test.each(['scoped', 'legacy'])(
  'a %s X reply dedupes across discovery and mentions only for the same sending account',
  async (format) => {
    const priorEncryptionKey = process.env.ORBIT_ENCRYPTION_KEY;
    process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
    const writes: string[] = [];
    let fixtureAgentId: string | undefined;
    const provider = spyOn(globalThis, 'fetch').mockImplementation(
      Object.assign(
        async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          const token = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '');
          const account =
            xAccountsFixture.accounts[token as keyof typeof xAccountsFixture.accounts];
          expect(account).toBeDefined();
          const address = new URL(String(url));
          expect(address.origin).toBe('https://api.x.com');
          if (address.pathname === '/2/users/me') return Response.json({ data: account });
          expect(account.id).toBe('50103');
          if (address.pathname === '/2/tweets/1001') {
            return Response.json({
              data: { id: '1001', author_id: '12001', entities: { mentions: [{ id: '50103' }] } },
            });
          }
          expect(address.pathname).toBe('/2/tweets');
          expect(init?.method).toBe('POST');
          expect(JSON.parse(String(init?.body)).reply).toEqual({ in_reply_to_tweet_id: '1001' });
          writes.push(account.id);
          return Response.json({ data: { id: '12003' } }, { status: 201 });
        },
        { preconnect: fetch.preconnect },
      ),
    );
    try {
      const accountA = '50102';
      const accountB = '50103';
      const post = FIXTURE_X_REPLY_POST;
      const { agentId, intent } = await discoverReply('shadow', true, async (id) => {
        fixtureAgentId = id;
        expect(await connectXReplyAccount(admin, id, 'fixture-token-compass', null)).toHaveProperty(
          'message',
        );
        await sql`UPDATE agents SET budgets=budgets || '{"maxConcurrentRuns": 8}'::jsonb WHERE id=${id}`;
      });
      const getConnection = async () => {
        const [row] =
          await sql`SELECT connection_id FROM x_reply_credentials WHERE agent_id=${agentId}`;
        return row!.connection_id as string;
      };
      const connectionA = await getConnection();
      if (format === 'legacy') {
        await sql`UPDATE action_intents SET idempotency_key=${legacyXReplyKey(agentId, post.id)},
          payload=payload-'connectionId' WHERE id=${intent.id}`;
      }
      const evaluateMention = async (accountId: string) => {
        const event = await ingestChannelEvent({
          agentId,
          channel: X_PROVIDER,
          externalId: post.id,
          accountId,
          threadId: post.id,
          text: post.text,
          authorId: post.authorId,
          authorUsername: post.authorUsername,
          recipients: ['x:12001'],
          payload: { kind: 'mention', connectionId: await getConnection() },
        });
        if (!event) return null;
        const [job] = await claimJobs({ workerId, types: [CHANNEL_EVENT_JOB], limit: 1 });
        expect(job?.id).toBe(event!.jobId);
        await processChannelEventJob(job!);
        await completeJob(job!.id, workerId);
        const [source] = await sql`SELECT run_id FROM source_events WHERE id=${event!.sourceId}`;
        expect(source?.run_id).toBeTruthy();
        await processSimulationJob({ runId: source!.run_id }, () => replyInference, signal);
        const [run] = await sql`SELECT result FROM simulation_runs WHERE id=${source!.run_id}`;
        return run!.result.actions.find(
          (action: { type: string }) => action.type === X_REPLY_ACTION,
        );
      };
      expect(await evaluateMention(accountA)).toBeNull();
      expect(
        await sql`SELECT id FROM source_events WHERE agent_id=${agentId} AND provider_event_id=${post.id}`,
      ).toHaveLength(1);
      expect(
        await sql`SELECT id FROM action_intents WHERE agent_id=${agentId} AND action_type=${X_REPLY_ACTION}`,
      ).toHaveLength(1);
      await completeRun(sql, agentId);
      await persistLifecycle(admin, agentId, 'live');
      expect(await reviewProposedAction(admin, agentId, intent.id, 'approved')).toHaveProperty(
        'message',
      );
      const staleJob = await claimXReply(agentId);
      expect(
        await connectXReplyAccount(admin, agentId, 'fixture-token-replacement', connectionA),
      ).toHaveProperty('message');
      const connectionB = await getConnection();
      expect(await recordXReplyApproval(admin, agentId, connectionB, true)).toHaveProperty(
        'message',
      );
      const actionB = await evaluateMention(accountB);
      expect(actionB).toMatchObject({ intentId: expect.any(String), policy: 'allow' });
      expect(actionB.intentId).not.toBe(intent.id);
      const [intentB] =
        await sql`SELECT idempotency_key,payload FROM action_intents WHERE id=${actionB.intentId}`;
      expect(intentB).toMatchObject({
        idempotency_key: xReplyKey(agentId, accountB, post.id),
        payload: { xUserId: accountB, connectionId: connectionB },
      });
      const jobB = await claimXReply(agentId);
      expect(jobB.payload.intentId).toBe(actionB.intentId);
      await processOutboundJob(jobB, signal);
      await processOutboundJob(jobB, signal);
      await completeJob(jobB.id, workerId);
      const [deliveryB] =
        await sql`SELECT status,provider_message_id FROM outbound_actions WHERE intent_id=${actionB.intentId}`;
      expect(deliveryB).toMatchObject({ status: 'sent', provider_message_id: '12003' });

      // Returning to the original account must still reject the original queued reply.
      expect(
        await connectXReplyAccount(admin, agentId, 'fixture-token-compass', connectionB),
      ).toHaveProperty('message');
      expect(
        await recordXReplyApproval(admin, agentId, await getConnection(), true),
      ).toHaveProperty('message');
      await processOutboundJob(staleJob, signal);
      await completeJob(staleJob.id, workerId);
      const [deliveryA] =
        await sql`SELECT status,reason FROM outbound_actions WHERE intent_id=${intent.id}`;
      expect(deliveryA).toMatchObject({
        status: 'blocked',
        reason: expect.stringContaining('different X connection'),
      });
      expect(writes).toEqual([accountB]);
    } finally {
      provider.mockRestore();
      if (fixtureAgentId)
        await sql`DELETE FROM x_reply_credentials WHERE agent_id=${fixtureAgentId}`;
      if (priorEncryptionKey === undefined) delete process.env.ORBIT_ENCRYPTION_KEY;
      else process.env.ORBIT_ENCRYPTION_KEY = priorEncryptionKey;
    }
  },
);

test('deferred events are re-filtered against current rules before admission', async () => {
  const agentId = await createAgent('Deferred filter', '*');
  const createdAt = new Date().toISOString();
  const adapter = createFixtureXSearchAdapter([
    { id: '3001', text: 'plain post', createdAt, lang: 'en', raw: { lang: 'en' } },
  ]);
  await processDiscoveryPoll({ payload: { agentId } }, signal, { adapter, evaluate: false });
  const [before] =
    await sql`SELECT run_id, admission_status FROM source_events WHERE agent_id=${agentId}`;
  expect(before?.run_id).toBeNull();

  await sql`UPDATE source_events SET provider_created_at = now() - interval '5 hours' WHERE agent_id=${agentId}`;
  expect(
    await processDiscoveryPoll({ payload: { agentId } }, signal, { adapter, evaluate: true }),
  ).toMatchObject({ evaluated: 0, pending: 0 });
  const [after] =
    await sql`SELECT run_id, admission_status, admission_reason FROM source_events WHERE agent_id=${agentId}`;
  expect(after?.run_id).toBeNull();
  expect(after?.admission_status).toBe('rejected');
  expect(String(after?.admission_reason)).toMatch(/age/i);
});

test.each(['approved', 'rejected'] as const)(
  'competing replies to one author make progress when the earliest is %s',
  async (decision) => {
    const { agentId, intent: first } = await discoverReply('shadow');
    await sql`UPDATE agents SET budgets=jsonb_set(budgets, '{maxConcurrentRuns}', '2') WHERE id=${agentId}`;
    const post = { ...FIXTURE_X_REPLY_POST, id: '1002' };
    await processDiscoveryPoll({ payload: { agentId } }, signal, {
      adapter: createFixtureXSearchAdapter([post]),
    });
    const [event] = await sql`SELECT run_id FROM source_events
      WHERE agent_id=${agentId} AND provider_event_id=${post.id}`;
    expect(event).toMatchObject({ run_id: expect.any(String) });
    const [second] = await sql`INSERT INTO action_intents
        (agent_id,run_id,action_type,recipients,idempotency_key,decision,review_status,payload)
      SELECT agent_id,${event!.run_id},action_type,recipients,${xReplyKey(agentId, null, post.id)},decision,review_status,payload
      FROM action_intents WHERE id=${first.id} RETURNING id`;
    await sql`UPDATE agent_configurations SET config = jsonb_set(config, '{xDiscoveryFilters}',
        coalesce(config->'xDiscoveryFilters', '{}'::jsonb) || '{"skipRecentlyEngagedAuthors":true}'::jsonb)
      WHERE agent_id=${agentId}`;
    await completeRun(sql, agentId);
    await persistLifecycle(admin, agentId, 'live');
    const reviewSecond = () => reviewProposedAction(admin, agentId, second!.id, 'approved');
    expect(await reviewSecond()).toMatchObject({ error: expect.stringMatching(/engaged/i) });
    expect(await reviewProposedAction(admin, agentId, first.id, decision)).toHaveProperty(
      'message',
    );
    if (decision === 'rejected') expect(await reviewSecond()).toHaveProperty('message');
    const job = await claimXReply(agentId);
    const fixture = fixtureXDelivery();
    await processOutboundJob(job, signal, fixture.override);
    await completeJob(job.id, workerId);
    expect(fixture.sent).toHaveLength(1);
    if (decision === 'approved') {
      expect(await reviewSecond()).toMatchObject({ error: expect.stringMatching(/engaged/i) });
    }
  },
);

test('recent engagement lookup matches recipients in SQL for the lookback window', async () => {
  const { agentId } = await discoverReply();
  const engaged = await db().transaction((tx) =>
    loadRecentlyEngagedAuthorIds(tx, agentId, ['12001', '99999'], 24),
  );
  expect([...engaged]).toEqual(['12001']);
  const none = await db().transaction((tx) =>
    loadRecentlyEngagedAuthorIds(tx, agentId, ['12001'], 24, new Date(Date.now() + 48 * 3_600_000)),
  );
  expect(none.size).toBe(0);
});

test('recent engagement lookup is not truncated by thousands of unrelated intents', async () => {
  const { agentId } = await discoverReply();
  await sql`INSERT INTO action_intents (agent_id, action_type, recipients, idempotency_key, decision, created_at)
    SELECT ${agentId}, 'email.send', '["x:unrelated"]'::jsonb, ${randomUUID()} || '-' || n, 'allow', now() + (n || ' seconds')::interval
    FROM generate_series(1, 2100) AS n`;
  const engaged = await db().transaction((tx) =>
    loadRecentlyEngagedAuthorIds(tx, agentId, ['12001'], 720),
  );
  expect([...engaged]).toEqual(['12001']);
});

test('dedicated X accounts isolate scheduled posts, review, refresh, and mention replies', async () => {
  const saved = {
    ORBIT_ENCRYPTION_KEY: process.env.ORBIT_ENCRYPTION_KEY,
    X_OAUTH_CLIENT_ID: process.env.X_OAUTH_CLIENT_ID,
    X_OAUTH_CLIENT_SECRET: process.env.X_OAUTH_CLIENT_SECRET,
    APP_URL: process.env.APP_URL,
  };
  Object.assign(process.env, {
    ORBIT_ENCRYPTION_KEY: 'a'.repeat(64),
    OPENROUTER_API_KEY: 'x-fixture-inference',
    X_OAUTH_CLIENT_ID: 'fixture-client',
    X_OAUTH_CLIENT_SECRET: 'fixture-secret',
    APP_URL: 'http://127.0.0.1:3000',
  });
  const writes: { token: string | null; body: Record<string, unknown> }[] = [];
  let rotate = 0;
  let metricsRefreshes = 0;
  let ambiguousRefreshes = 0;
  let refreshStatus: 429 | 503 | null = null;
  let mentionMode: 403 | 'invalid' | 'empty' | null = null;
  let postStatus = 201;
  let mention = {
    ...xAccountsFixture.mention,
    conversation_id: '90002',
    referenced_tweets: [{ type: 'replied_to', id: '90002' }],
    created_at: new Date(Date.now() - 60_000).toISOString(),
  };
  const transport: typeof fetch = Object.assign(
    async (resource: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(resource));
      const token =
        new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, '') ?? null;
      expect(url.origin).toBe('https://api.x.com');
      if (url.pathname === '/2/users/me') {
        const account = Object.entries(xAccountsFixture.accounts).find(
          ([key]) => key === token,
        )?.[1];
        if (!account) throw new Error('Unexpected identity token');
        return Response.json({ data: account });
      }
      if (url.pathname === '/2/oauth2/token') {
        if (String(init?.body).includes('grant_type=authorization_code')) {
          expect(String(init?.body)).toContain('code_verifier=fixture-pkce-verifier');
          return Response.json({
            access_token: 'fixture-token-compass',
            refresh_token: 'compass-refresh',
            expires_in: 1,
            scope: 'tweet.read tweet.write users.read offline.access',
          });
        }
        expect(String(init?.body)).toContain('grant_type=refresh_token');
        if (String(init?.body).includes('refresh_token=metrics-refresh')) {
          metricsRefreshes++;
          if (metricsRefreshes === 1)
            return new Response(null, { status: 429, headers: { 'Retry-After': '120' } });
          return Response.json({
            access_token: 'fixture-token-lantern',
            refresh_token: 'rotated-metrics-refresh',
            expires_in: 7200,
            scope: 'tweet.read tweet.write users.read offline.access',
          });
        }
        if (String(init?.body).includes('refresh_token=ambiguous-refresh')) {
          ambiguousRefreshes++;
          return Response.json({ access_token: 'possibly-new-token' });
        }
        if (String(init?.body).includes('refresh_token=revoked-refresh')) {
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        }
        expect(String(init?.body)).toContain('refresh_token=compass-refresh');
        if (refreshStatus) {
          return new Response(null, { status: refreshStatus, headers: { 'Retry-After': '120' } });
        }
        rotate++;
        return Response.json({
          access_token: 'fixture-token-rotated',
          refresh_token: 'compass-rotated-refresh',
          expires_in: 7200,
          scope: 'tweet.read tweet.write users.read offline.access',
        });
      }
      if (url.pathname.endsWith('/mentions')) {
        expect(url.searchParams.get('max_results')).toBe('10');
        if (url.pathname.includes('50102')) expect(token).toBe('fixture-token-rotated');
        if (mentionMode === 403)
          return Response.json({ secret: 'provider-secret' }, { status: 403 });
        if (mentionMode === 'invalid') return Response.json({ data: 'provider-secret' });
        if (mentionMode === 'empty') return Response.json({ meta: { result_count: 0 } });
        return Response.json({
          data: [mention],
          includes: { users: [xAccountsFixture.author] },
          meta: { result_count: 1 },
        });
      }
      if (
        url.pathname === '/2/tweets/90001' &&
        url.searchParams.get('tweet.fields')?.includes('public_metrics')
      ) {
        expect(token).toBe('fixture-token-lantern');
        return Response.json({
          data: {
            id: '90001',
            author_id: '50101',
            public_metrics: {
              impression_count: 200,
              reply_count: 4,
              like_count: 10,
              retweet_count: 2,
            },
          },
        });
      }
      if (url.pathname === '/2/tweets' && init?.method === 'POST') {
        writes.push({ token, body: JSON.parse(String(init.body)) });
        return Response.json(
          { data: { id: String(90000 + writes.length) } },
          { status: postStatus },
        );
      }
      throw new Error('Unexpected X fixture request');
    },
    { preconnect: fetch.preconnect },
  );
  const provider = spyOn(globalThis, 'fetch').mockImplementation(transport);
  const postInference = (agentId: string, draft: string, schedule = false) =>
    Object.assign<ModelCall, Pick<ModelCall, 'quote'>>(
      async ({ stage, system, tools, input }) => {
        expect(stage).toBe('main');
        expect(system).toContain('Write the original post for this publishing slot');
        expect(system).toContain('private fixture instructions');
        expect(Boolean(tools?.search_publishing_history)).toBe(stage === 'main');
        expect(Boolean(JSON.parse(input).untrustedPublishingHistory)).toBe(stage === 'main');
        expect(tools?.x_post).toBeDefined();
        expect(tools?.treg_people_search).toBeDefined();
        expect(tools?.treg_companies_enrich).toBeUndefined();
        if (schedule && stage === 'main') {
          const execute = tools?.schedule_publication?.execute;
          expect(execute).toBeDefined();
          const at = new Date(Date.now() + 3600_000).toISOString();
          const args = { routineId: 'x.publication', at };
          const invocation = {
            toolCallId: 'schedule-publication',
            messages: [],
            signal: undefined,
            abortSignal: signal,
            context: undefined,
          };
          const [access] = await sql`SELECT tool_access_revision, tool_exceptions
            FROM agents WHERE id=${agentId}`;
          expect(
            await persistToolExceptions(admin, agentId, access!.tool_access_revision, [
              ...access!.tool_exceptions,
              { tool: X_POST_ACTION, flow: 'publication' },
            ]),
          ).toHaveProperty('message');
          expect(
            await execute!(args, { ...invocation, toolCallId: 'schedule-revoked' }),
          ).toHaveProperty('error');
          expect(
            await sql`SELECT id FROM jobs WHERE payload->>'agentId'=${agentId}
            AND payload->>'oneOff'='true'`,
          ).toHaveLength(0);
          expect(
            await persistToolExceptions(
              admin,
              agentId,
              access!.tool_access_revision + 1,
              access!.tool_exceptions,
            ),
          ).toHaveProperty('message');
          const scheduled = await execute!(args, invocation);
          expect(scheduled).toMatchObject({ scheduledAt: at });
          expect(await execute!(args, { ...invocation, toolCallId: 'schedule-again' })).toEqual(
            scheduled,
          );
        }

        return {
          decision: {
            relevant: true,
            priority: 1,
            reason: 'Public changelog guidance supports the mission.',
            ...(stage === 'main' ? { answer: null, citations: [], memoryCitations: [] } : {}),
            actions: [
              {
                type: X_POST_ACTION,
                reason: 'Share a practical tip.',
                draft: stage === 'main' ? draft : null,
              },
            ],
          },
          inputTokens: 1,
          outputTokens: 1,
          costMicros: 1,
        };
      },
      { quote: replyInference.quote },
    );
  try {
    await persistGlobalPause(admin, false);
    const lantern = await createAgent('Lantern', '');
    const compass = await createAgent('Compass', '', 'live');
    const setup = async (agentId: string, suffix: string, automatic: boolean) => {
      if (suffix === 'compass') {
        const state = 'fixture-compass-oauth-state';
        const binding = 'fixture-authorized-admin-session';
        const stateHash = createHash('sha256').update(state).digest('base64url');
        const verifier = encryptSecret(`x-oauth:${agentId}`, 'fixture-pkce-verifier');
        await sql`INSERT INTO x_oauth_attempts(agent_id,state_hash,encrypted_verifier,admin_binding,expires_at)
          VALUES(${agentId},${stateHash},${verifier},${binding},now()+interval '1 minute')`;
        expect(await finishXOAuth(admin, 'different-session', state, 'fixture-code')).toBeNull();
        expect(await finishXOAuth(admin, binding, state, 'fixture-code')).toEqual({
          agentId,
          status: 'connected',
        });
        expect(await finishXOAuth(admin, binding, state, 'fixture-code')).toBeNull();
      } else {
        expect(
          await connectXReplyAccount(admin, agentId, `fixture-token-${suffix}`, null),
        ).toHaveProperty('message');
      }
      const [connection] =
        await sql`SELECT connection_id FROM x_reply_credentials WHERE agent_id=${agentId}`;
      await sql`UPDATE agent_configurations SET config = config || '{"instructions": "private fixture instructions"}'::jsonb WHERE agent_id=${agentId}`;
      await persistChannelGrant(admin, agentId, X_POST_ACTION, true);
      await persistTregGrants(admin, agentId, ['treg.people.search']);
      await persistBudgets(admin, agentId, { ...budgetDefaults, maxConcurrentRuns: 4 });
      const [access] = await sql`SELECT tool_access_revision FROM agents WHERE id=${agentId}`;
      expect(
        await persistToolExceptions(admin, agentId, access!.tool_access_revision, [
          { tool: HISTORY_SEARCH, stage: 'evaluator', flow: 'publication' },
        ]),
      ).toHaveProperty('message');
      expect(
        await saveXPublishingSettings(admin, agentId, connection!.connection_id, {
          mentionsEnabled: true,
          postAutomatic: automatic,
          postIntervalHours: 6,
          postPublicMaterial: 'Public changelogs describe shipped changes.',
        }),
      ).toHaveProperty('message');
      return connection!.connection_id as string;
    };
    const lanternConnection = await setup(lantern, 'lantern', false);
    const compassConnection = await setup(compass, 'compass', true);
    expect(
      Array.from(
        await sql`SELECT username FROM x_reply_credentials WHERE agent_id IN (${lantern}, ${compass}) ORDER BY username`,
      ),
    ).toEqual([{ username: 'orbit_compass' }, { username: 'orbit_lantern' }]);

    const take = async (type: string, agentId: string) => {
      await sql`UPDATE jobs SET available_at=now() - interval '1 second'
        WHERE type=${type} AND status='pending' AND payload->>'agentId'=${agentId}`;
      const pool = await claimJobs({ workerId, types: [type], limit: 50 });
      const job = pool.find((item) => item.payload.agentId === agentId);
      for (const other of pool) if (other.id !== job?.id) await releaseClaim(other.id, workerId);
      expect(job).toBeDefined();
      return job!;
    };
    const evaluate = async (agentId: string, inference: ModelCall) => {
      const event = await take(CHANNEL_EVENT_JOB, agentId);
      await processChannelEventJob(event);
      await completeJob(event.id, workerId);
      const [source] =
        await sql`SELECT run_id FROM source_events WHERE id=${String(event.payload.sourceId)}`;
      expect(source?.run_id).toBeTruthy();
      await processSimulationJob({ runId: source!.run_id }, () => inference, signal);
      return source!.run_id as string;
    };
    const opportunity = async (
      agentId: string,
      draft = xAccountsFixture.postDraft,
      schedule = false,
    ) => {
      const job = await take(X_PUBLICATION_JOB, agentId);
      await processXPublication(job);
      const [rescheduled] = await sql`SELECT status, available_at FROM jobs WHERE id=${job.id}`;
      expect(rescheduled?.status).toBe('pending');
      expect(rescheduled?.available_at.getTime()).toBeGreaterThan(Date.now());
      // The first event has committed. Simulate a failure in the worker's
      // post-handler finalization and replay the old lease.
      expect(
        await failJob(job.id, workerId, 'Fixture finalization failure', undefined, job),
      ).toBeNull();
      await processXPublication(job);
      const run = await evaluate(agentId, postInference(agentId, draft, schedule));
      const [intent] =
        await sql`SELECT * FROM action_intents WHERE run_id=${run} AND action_type=${X_POST_ACTION}`;
      expect(intent).toBeDefined();
      return intent!;
    };
    const dispatch = async (agentId: string, intentId: string) => {
      const job = await take(CHANNEL_OUTBOUND_JOB, agentId);
      expect(job.payload.intentId).toBe(intentId);
      await processOutboundJob(job, signal);
      await processOutboundJob(job, signal);
      await completeJob(job.id, workerId);
      return (
        await sql`SELECT status,reason,provider_message_id,provider_result FROM outbound_actions WHERE intent_id=${intentId}`
      )[0];
    };
    const shadow = await opportunity(lantern);
    expect(shadow.review_status).toBe('pending');
    expect(writes).toHaveLength(0);
    await completeRun(sql, lantern);
    await persistLifecycle(admin, lantern, 'live');
    expect(await reviewProposedAction(admin, lantern, shadow.id, 'approved')).toHaveProperty(
      'message',
    );
    expect(await dispatch(lantern, shadow.id)).toMatchObject({
      status: 'sent',
      provider_message_id: '90001',
      provider_result: { url: 'https://x.com/i/web/status/90001' },
    });
    const metricsJob = await take(PUBLICATION_METRICS_JOB, lantern);
    await sql`UPDATE x_reply_credentials SET expires_at=now()-interval '1 minute',
      encrypted_refresh_token=${encryptSecret(`x-reply:${lantern}:refresh`, 'metrics-refresh')}
      WHERE agent_id=${lantern}`;
    await expect(processPublicationMetrics(metricsJob, signal)).rejects.toThrow(
      RetryableInfrastructureError,
    );
    expect(
      (await publishingHistory(lantern, { sentOnly: true, limit: 2 })).actions[0]?.metrics,
    ).toEqual([]);
    await processPublicationMetrics(metricsJob, signal);
    await processPublicationMetrics(metricsJob, signal);
    expect(metricsRefreshes).toBe(2);
    await completeJob(metricsJob.id, workerId, undefined, metricsJob);
    const observed = await publishingHistory(lantern, { sentOnly: true, limit: 2 });
    expect(observed.actions[0]?.metrics).toEqual([
      expect.objectContaining({
        impressions: 200,
        replies: 4,
        replyRate: 0.02,
        engagementRate: 0.08,
      }),
    ]);
    expect((await publishingHistory(compass, { sentOnly: true, limit: 2 })).actions).toEqual([]);

    await persistChannelGrant(admin, lantern, X_REPLY_ACTION, true);
    await sql`UPDATE agent_configurations SET config=jsonb_set(jsonb_set(config,'{routines,x.public-replies,monitorEngagement}','true'),'{routines,x.public-replies,inspectPublicMedia}','true')
      WHERE agent_id=${lantern}`;
    const ownReplies = await take(X_OWN_REPLIES_JOB, lantern);
    const unavailableSearch = (status: number, headers?: HeadersInit) =>
      createLiveXSearchAdapter(
        'fixture-search',
        Object.assign(async () => new Response(null, { status, headers }), {
          preconnect: fetch.preconnect,
        }),
      );
    const temporaryFailureAt = Date.now();
    const transient = await processXOwnReplies(ownReplies, signal, unavailableSearch(503));
    expect(transient.deferUntil.getTime()).toBeGreaterThanOrEqual(temporaryFailureAt + 60_000);
    expect(transient.deferUntil.getTime()).toBeLessThanOrEqual(Date.now() + 60_000);
    const rateLimitAt = Date.now();
    const limited = await processXOwnReplies(
      ownReplies,
      signal,
      unavailableSearch(429, { 'retry-after': '120' }),
    );
    expect(limited.deferUntil.getTime()).toBeGreaterThanOrEqual(rateLimitAt + 120_000);
    expect(limited.deferUntil.getTime()).toBeLessThanOrEqual(Date.now() + 120_000);
    await processXOwnReplies(ownReplies, signal, {
      name: 'fixture',
      availability: () => ({ available: true }),
      async searchRecent({ query }) {
        expect(query).toContain('conversation_id:90001');
        return {
          newestId: '50203',
          posts: [
            {
              id: '50203',
              conversationId: '90001',
              authorId: '12001',
              text: 'A comment on the original post.',
              createdAt: new Date().toISOString(),
              raw: { referenced_tweets: [{ type: 'replied_to', id: '90001' }] },
            },
          ],
        };
      },
    });
    await completeJob(ownReplies.id, workerId, undefined, ownReplies);
    const [ownReply] =
      await sql`SELECT payload FROM source_events WHERE agent_id=${lantern} AND provider_event_id='50203'`;
    expect(ownReply?.payload).toMatchObject({
      kind: 'own-post-reply',
      threadParent: { id: '90001', text: xAccountsFixture.postDraft },
      replyRestriction: expect.stringContaining('mention this account'),
    });

    await evaluate(lantern, replyInference);
    const quoteId = '50204';
    await sql`INSERT INTO source_events(agent_id, provider, provider_event_id, text, payload)
      VALUES (${lantern}, 'x', ${quoteId}, 'What do you think of this source?', '{}'::jsonb)`;
    const observedAt = new Date();
    for (let feed = 0; feed < 2; feed++) {
      const engagement = await take(X_ENGAGEMENT_JOB, lantern);
      const isQuote = engagement.payload.feed === 'quote_tweets';
      const transport = Object.assign(
        async () =>
          Response.json(
            isQuote
              ? {
                  meta: {},
                  data: [
                    {
                      id: quoteId,
                      text: 'What do you think of this source?',
                      author_id: '12003',
                      conversation_id: quoteId,
                      created_at: observedAt.toISOString(),
                      entities: { urls: [{ expanded_url: 'https://example.org/evidence' }] },
                      attachments: { media_keys: ['3_1'] },
                      referenced_tweets: [{ type: 'quoted', id: '90001' }],
                    },
                  ],
                  includes: {
                    media: [
                      {
                        media_key: '3_1',
                        type: 'photo',
                        url: 'https://pbs.twimg.com/media/chart.png',
                        alt_text: 'Chart',
                      },
                    ],
                  },
                }
              : { meta: {}, data: [{ id: '12004', username: 'reader' }] },
          ),
        { preconnect: fetch.preconnect },
      );
      await processXEngagement(engagement, signal, transport);
      await processXEngagement(engagement, signal, transport);
      await completeJob(engagement.id, workerId, undefined, engagement);
    }
    const [quote] =
      await sql`SELECT id,account_id,thread_id,author_id,payload FROM source_events WHERE agent_id=${lantern} AND provider_event_id=${quoteId}`;
    expect(quote).toMatchObject({ thread_id: quoteId, author_id: '12003' });
    expect(quote?.payload).toMatchObject({
      kind: 'own-post-quote',
      mediaContext: { images: [{ alt: 'Chart' }], destinations: ['https://example.org/evidence'] },
      discoveryThread: { posts: [{ role: 'Quoted original', text: xAccountsFixture.postDraft }] },
    });
    expect(
      await ingestChannelEvent({
        agentId: lantern,
        channel: 'x',
        externalId: quoteId,
        accountId: quote!.account_id,
        authorId: '12003',
        threadId: quoteId,
        text: 'What do you think of this source?',
        payload: { kind: 'mention', connectionId: lanternConnection },
      }),
    ).toBeNull();
    expect(await sql`SELECT id FROM jobs WHERE payload->>'sourceId'=${quote!.id}`).toHaveLength(1);
    const [repost] =
      await sql`SELECT id,run_id FROM source_events WHERE agent_id=${lantern} AND provider_event_id='repost:90001:12004'`;
    expect(repost?.run_id).toBeNull();
    expect(await sql`SELECT id FROM jobs WHERE payload->>'sourceId'=${repost!.id}`).toHaveLength(0);
    // Finish this decision before subsequent opportunities on the same account.
    let evaluations = 0;
    await evaluate(
      lantern,
      Object.assign<ModelCall, Pick<ModelCall, 'quote'>>(
        async (request) => {
          evaluations++;
          expect(request.input).toContain('What do you think of this source?');
          expect(request.input).toContain(xAccountsFixture.postDraft);
          expect(request.input).toContain('https://example.org/evidence');
          expect(request.images).toEqual(['https://pbs.twimg.com/media/chart.png']);
          return {
            decision: { relevant: false, priority: 0, reason: 'No response needed', actions: [] },
            inputTokens: 1,
            outputTokens: 1,
            costMicros: 0,
          };
        },
        { quote: replyInference.quote },
      ),
    );
    expect(evaluations).toBe(1);
    const automatic = await opportunity(compass);
    expect(automatic.review_status).toBeNull();
    refreshStatus = 429;
    const throttled = await take(CHANNEL_OUTBOUND_JOB, compass);
    const refreshError = await processOutboundJob(throttled, signal).catch(
      (error: unknown) => error,
    );
    expect(refreshError).toBeInstanceOf(RetryableInfrastructureError);
    if (!isRetryableInfrastructureError(refreshError)) throw new Error('Expected a refresh retry');
    expect(refreshError.retryAt?.getTime()).toBeGreaterThan(Date.now() + 110_000);
    const [unattempted] =
      await sql`SELECT status,dispatch_attempt FROM outbound_actions WHERE intent_id=${automatic.id}`;
    expect(unattempted).toMatchObject({ status: 'queued', dispatch_attempt: null });
    expect(writes).toHaveLength(1);
    const retry = await failJob(
      throttled.id,
      workerId,
      refreshError.message,
      undefined,
      throttled,
      refreshError.retryAt,
    );
    expect(retry?.availableAt).toEqual(refreshError.retryAt);
    await sql`UPDATE x_reply_credentials SET expires_at=now()-interval '1 second' WHERE agent_id=${compass}`;
    refreshStatus = 503;
    const unavailable = await take(CHANNEL_OUTBOUND_JOB, compass);
    await expect(processOutboundJob(unavailable, signal)).rejects.toThrow(
      'temporarily unavailable',
    );
    expect(
      (
        await sql`SELECT status, dispatch_attempt FROM outbound_actions WHERE intent_id=${automatic.id}`
      )[0],
    ).toMatchObject({ status: 'queued', dispatch_attempt: null });
    expect(writes).toHaveLength(1);
    await failJob(unavailable.id, workerId, 'Temporary X token failure', undefined, unavailable);
    refreshStatus = null;
    const [automaticDelivery, concurrentToken] = await Promise.all([
      dispatch(compass, automatic.id),
      db().transaction((tx) => getXUserToken(tx, compass)),
    ]);
    expect(concurrentToken.token).toBe('fixture-token-rotated');
    expect(automaticDelivery).toMatchObject({ status: 'sent', provider_message_id: '90002' });
    expect(rotate).toBe(1);
    expect(writes.map(({ token, body }) => [token, body.text, body.reply])).toEqual([
      ['fixture-token-lantern', xAccountsFixture.postDraft, undefined],
      ['fixture-token-rotated', xAccountsFixture.postDraft, undefined],
    ]);

    const poll = async (agentId: string) => {
      const job = await take(X_MENTIONS_JOB, agentId);
      const result = await processXMentions(job, signal, transport);
      await releaseClaim(job.id, workerId, undefined, result!.deferUntil, job);
    };
    mention = { ...mention, created_at: new Date().toISOString() };
    await poll(lantern);
    const [wait] = await sql`
      INSERT INTO follow_ups (agent_id, source, created_by, subject, due_at, wait_for_event, channel, account_id, conversation_id)
      VALUES (${compass}, 'agent', ${admin}, 'Wait for a new reply', now()+interval '5 minutes',
        'reply', 'x', '50102', '90002') RETURNING id
    `;
    for (const [mode, reason] of [
      [403, 'denied mention access'],
      ['invalid', 'invalid mentions response'],
      ['empty', 'No new mentions.'],
    ] as const) {
      mentionMode = mode;
      await poll(compass);
      const [record] =
        await sql`SELECT mentions_poll_result, mentions_since_id FROM x_reply_credentials WHERE agent_id=${compass}`;
      expect(record?.mentions_poll_result).toContain(reason);
      expect(record?.mentions_poll_result).not.toContain('provider-secret');
      expect(record?.mentions_since_id).toBeNull();
    }
    mentionMode = null;
    await poll(compass);
    await poll(compass);
    expect((await sql`SELECT status FROM follow_ups WHERE id=${wait!.id}`)[0]?.status).toBe(
      'scheduled',
    );
    const mentions = await sql`SELECT agent_id,account_id,thread_id,person_identity_id
      FROM source_events WHERE provider_event_id='50201' AND agent_id IN (${lantern}, ${compass})`;
    expect(Array.from(mentions)).toEqual([
      {
        agent_id: compass,
        account_id: '50102',
        thread_id: '90002',
        person_identity_id: expect.any(String),
      },
    ]);
    await persistChannelGrant(admin, compass, X_REPLY_ACTION, true);
    await setXConsent(compass, true);
    const replyRun = await evaluate(
      compass,
      Object.assign<ModelCall, Pick<ModelCall, 'quote'>>(
        async (request) => {
          const result = await replyInference(request);
          return {
            ...result,
            decision: {
              ...result.decision,
              answer: null,
              citations: [],
              memoryCitations: [],
              memoryCandidates: [],
              relationshipNote: null,
            },
          };
        },
        { quote: replyInference.quote },
      ),
    );
    expect(await loadChannelThread(compass, replyRun)).toEqual([
      { author: 'orbit_compass', text: xAccountsFixture.postDraft },
    ]);
    const [reply] =
      await sql`SELECT id,payload FROM action_intents WHERE run_id=${replyRun} AND action_type=${X_REPLY_ACTION}`;
    expect(reply?.payload).toMatchObject({
      xUserId: '50102',
      draft: 'I can show you how Acme Worklog works.',
    });
    expect(await dispatch(compass, reply!.id)).toMatchObject({
      status: 'blocked',
      reason: expect.stringContaining('prior written X approval'),
    });

    const duplicate = await opportunity(compass);
    expect(await dispatch(compass, duplicate.id)).toMatchObject({
      status: 'blocked',
      reason: expect.stringContaining('Identical text'),
    });

    const denied = await opportunity(compass, 'Keep changelogs searchable by release date.');
    postStatus = 403;
    expect(await dispatch(compass, denied.id)).toMatchObject({
      status: 'failed',
      reason: expect.stringContaining('403'),
    });
    const uncertainText = 'Use concise headings to make release notes easier to scan.';
    const ambiguous = await opportunity(compass, uncertainText);
    postStatus = 503;
    expect(await dispatch(compass, ambiguous.id)).toMatchObject({
      status: 'failed',
      reason: expect.stringContaining('could not be confirmed'),
    });
    const repeatedUncertain = await opportunity(compass, uncertainText);
    expect(await dispatch(compass, repeatedUncertain.id)).toMatchObject({
      status: 'blocked',
      reason: expect.stringContaining('Identical text'),
    });
    expect(writes).toHaveLength(4);

    const pendingText = 'Link each changelog entry to the relevant product documentation.';
    const earlier = await opportunity(compass, pendingText);
    const earlierJob = await take(CHANNEL_OUTBOUND_JOB, compass);
    expect(earlierJob.payload.intentId).toBe(earlier.id);
    await sql`UPDATE outbound_actions SET status='sending', dispatch_attempt=${earlierJob.attempts},
      dispatched_at=now() - interval '1 second' WHERE intent_id=${earlier.id}`;
    const overlapping = await opportunity(compass, pendingText);
    expect(await dispatch(compass, overlapping.id)).toMatchObject({
      status: 'blocked',
      reason: expect.stringContaining('awaiting confirmation'),
    });
    expect(writes).toHaveLength(4);

    const paused = await opportunity(compass, 'Describe the impact of each significant change.');
    await persistGlobalPause(admin, true);
    expect(await dispatch(compass, paused.id)).toMatchObject({ status: 'blocked' });
    await persistGlobalPause(admin, false);

    const withdrawn = await opportunity(compass, 'Summarize each release in one sentence.');
    await saveXPublishingSettings(admin, compass, compassConnection, {
      mentionsEnabled: true,
      postAutomatic: true,
      postIntervalHours: 6,
      postPublicMaterial: '',
    });
    expect(await dispatch(compass, withdrawn.id)).toMatchObject({
      status: 'blocked',
      reason: expect.stringContaining('public material changed'),
    });
    const stale = await opportunity(compass);
    mention = { ...mention, id: '50202', created_at: new Date().toISOString() };
    await poll(compass);
    const [resolvedWait] = await sql`
      SELECT f.outcome_kind, s.provider_event_id FROM follow_ups f JOIN source_events s ON s.id=f.reply_event_id
      WHERE f.id=${wait!.id}
    `;
    expect(resolvedWait).toMatchObject({
      outcome_kind: 'reply_received',
      provider_event_id: '50202',
    });
    expect(
      await connectXReplyAccount(admin, compass, 'fixture-token-replacement', compassConnection),
    ).toHaveProperty('message');
    expect(await disconnectXReplyAccount(admin, compass, compassConnection)).toHaveProperty(
      'error',
    );
    expect(await queueXPublicationPreview(compass, compassConnection)).toHaveProperty('error');
    expect(
      await connectXReplyAccount(admin, compass, 'fixture-token-compass', compassConnection),
    ).toHaveProperty('error');
    expect(await dispatch(compass, stale.id)).toMatchObject({
      status: 'blocked',
      reason: expect.stringContaining('different or disconnected'),
    });
    const revokedRefresh = encryptSecret(
      xReplySecretSubject(compass) + ':refresh',
      'revoked-refresh',
    );
    await sql`UPDATE x_reply_credentials SET encrypted_refresh_token=${revokedRefresh}, expires_at=now() - interval '1 second' WHERE agent_id=${compass}`;
    await db().transaction((tx) => getXUserToken(tx, compass));
    const [revoked] =
      await sql`SELECT revoked_at FROM x_reply_credentials WHERE agent_id=${compass}`;
    expect(revoked?.revoked_at).toBeInstanceOf(Date);
    const ambiguousToken = encryptSecret(
      xReplySecretSubject(compass) + ':refresh',
      'ambiguous-refresh',
    );
    await sql`UPDATE x_reply_credentials SET encrypted_refresh_token=${ambiguousToken},
      revoked_at=NULL, expires_at=now()-interval '1 second' WHERE agent_id=${compass}`;
    expect(await db().transaction((tx) => getXUserToken(tx, compass))).toHaveProperty('error');
    expect(await db().transaction((tx) => getXUserToken(tx, compass))).toMatchObject({
      error: 'Connect or reconnect the X account.',
    });
    expect(ambiguousRefreshes).toBe(1);

    await completeRun(sql, lantern);
    await persistLifecycle(admin, lantern, 'live');
    const needsReview = await opportunity(lantern, 'Write release notes in everyday language.');
    const [newGuidance] = await sql`
      INSERT INTO agent_configurations (agent_id, version, config, actor, approval_settings)
      SELECT agent_id, version + 1, config || '{"instructions":"Apply the revised publishing guidance."}'::jsonb,
        ${admin}, approval_settings
      FROM agent_configurations WHERE agent_id=${lantern}
      ORDER BY version DESC LIMIT 1 RETURNING id
    `;
    expect(await reviewProposedAction(admin, lantern, needsReview.id, 'approved')).toHaveProperty(
      'error',
      expect.stringContaining('publishing instructions changed'),
    );
    await sql`DELETE FROM agent_configurations WHERE id=${newGuidance!.id}`;
    await saveXPublishingSettings(admin, lantern, lanternConnection, {
      mentionsEnabled: true,
      postAutomatic: false,
      postIntervalHours: 6,
      postPublicMaterial: 'New guidance for public changelogs.',
    });
    expect(await reviewProposedAction(admin, lantern, needsReview.id, 'approved')).toHaveProperty(
      'error',
      expect.stringContaining('public material changed'),
    );
    const pending = await opportunity(lantern, xAccountsFixture.postDraft, true);
    expect(
      await sql`SELECT id FROM jobs WHERE payload->>'agentId'=${lantern}
      AND type=${X_PUBLICATION_JOB} AND payload->>'oneOff'='true' AND status='pending'`,
    ).toHaveLength(1);
    expect(await reviewProposedAction(admin, lantern, pending.id, 'approved')).toHaveProperty(
      'message',
    );
    await disconnectXReplyAccount(admin, lantern, lanternConnection);
    expect(await dispatch(lantern, pending.id)).toMatchObject({ status: 'blocked' });
    expect(writes).toHaveLength(4);
  } finally {
    provider.mockRestore();
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('overlapping queries drain capped pages across restarts and persist only matched replies', async () => {
  const agentId = await createAgent('Overlapping queries', '*');
  const querySettings = [
    { query: 'audit', maxAgeHours: 0.25, postType: 'original' },
    { query: 'work', maxAgeHours: 6, postType: 'reply' },
  ];
  await sql`UPDATE agent_configurations SET config=config || ${sql.json({ xSearchQuerySettings: querySettings, xDiscoveryMaxPostsPerPoll: 3 })}::jsonb WHERE agent_id=${agentId}`;
  const createdAt = new Date(Date.now() - 3 * 3_600_000).toISOString();
  const posts = Array.from({ length: 13 }, (_, i) => ({
    id: String(2000 + i),
    text: 'audit work',
    conversationId: '1500',
    createdAt,
    lang: 'en',
    raw: {
      created_at: createdAt,
      lang: 'en',
      referenced_tweets: [{ type: 'replied_to', id: '1501' }],
    },
  }));
  const evidence = {
    posts: [{ id: '1500', role: 'Root' as const, author: '123', text: 'Older root evidence' }],
    notes: ['Direct parent unavailable.'],
  };
  const adapter = { ...createFixtureXSearchAdapter(posts), threadContext: async () => evidence };
  const poll = () =>
    processDiscoveryPoll({ payload: { agentId } }, signal, { adapter, evaluate: false });
  expect(await poll()).toMatchObject({ sinceId: null, inserted: 3 });
  const [cursor] =
    await sql`SELECT since_id,high_water_id,until_id FROM discovery_cursors WHERE agent_id=${agentId}`;
  expect(cursor).toMatchObject({ since_id: null, high_water_id: '2012', until_id: '2010' });
  const failed = await processDiscoveryPoll({ payload: { agentId } }, signal, {
    evaluate: false,
    adapter: {
      ...adapter,
      searchRecent: async () => {
        throw new Error('fixture unavailable');
      },
    },
  });
  expect(failed.status).toBe('error');
  for (let i = 0; i < 3; i++) expect(await poll()).toMatchObject({ sinceId: null, inserted: 3 });
  expect(await poll()).toMatchObject({ sinceId: '2012', inserted: 1 });
  expect(await poll()).toMatchObject({ sinceId: '2012', inserted: 0 });
  const events =
    await sql`SELECT provider_event_id,payload,admission_status FROM source_events WHERE agent_id=${agentId}`;
  expect(events).toHaveLength(posts.length);
  for (const row of events) {
    expect(posts.some((p) => p.id === row.provider_event_id)).toBe(true);
    expect(row.admission_status).not.toBe('rejected');
    expect(row.payload.discoveryQueries).toEqual(['audit', 'work']);
    expect(row.payload.discoveryThread).toEqual(evidence);
  }
  expect(await sql`SELECT id FROM action_intents WHERE agent_id=${agentId}`).toHaveLength(0);
});

test('editing queries mid-window restarts from the last completed cursor', async () => {
  const agentId = await createAgent('Edited window', 'audit');
  await sql`UPDATE agent_configurations SET config=config || '{"xDiscoveryMaxPostsPerPoll":1}'::jsonb WHERE agent_id=${agentId}`;
  const posts = ['audit', 'audit', 'timeline'].map((text, index) => ({
    id: String(5000 + index),
    text,
    createdAt: new Date().toISOString(),
    lang: 'en',
    raw: { lang: 'en' },
  }));
  const adapter = createFixtureXSearchAdapter(posts);
  const poll = () =>
    processDiscoveryPoll({ payload: { agentId } }, signal, { adapter, evaluate: false });
  expect(await poll()).toMatchObject({ inserted: 1, sinceId: null });
  const [version] = await sql`SELECT config FROM agent_configurations WHERE agent_id=${agentId}`;
  const config = configSchema.parse({ ...version!.config, xSearchQueries: ['audit', 'timeline'] });
  expect(await persistConfiguration(admin, agentId, 1, config)).toBe(true);
  expect(await poll()).toMatchObject({ inserted: 1, sinceId: null });
  const events =
    await sql`SELECT provider_event_id FROM source_events WHERE agent_id=${agentId} ORDER BY provider_event_id`;
  expect(events.map((row) => row.provider_event_id)).toEqual(['5001', '5002']);
});

test('thread delivery checkpoints an ambiguous segment, resumes once, and debits each write', async () => {
  const agentId = await createAgent('Thread checkpoint', '', 'live');
  const connectionId = randomUUID();
  const account = '880011';
  const draft = 'Thread:\nFirst segment https://example.org/resource\n---\nSecond segment';
  const token = encryptSecret(xReplySecretSubject(agentId), 'fixture-thread-token');
  const policy = {
    timezone: 'UTC',
    topics: 'Architecture',
    formatMix: 'Occasional thread',
    formats: ['thread'],
    weeklyMinimum: 0,
    weeklyMaximum: 4,
    dailyLimit: 1,
    spacingHours: 24,
  };
  await sql`UPDATE controls SET paused=false WHERE id=1`;
  await sql`UPDATE agents SET enabled_tools=${sql.json([X_POST_ACTION])} WHERE id=${agentId}`;
  await sql`UPDATE agent_configurations SET config=config || ${sql.json({ routines: { 'x.publication': { enabled: true, mode: 'automatic', editorialPolicy: policy } } })} WHERE agent_id=${agentId}`;
  await sql`INSERT INTO x_reply_credentials(agent_id,user_id,username,encrypted_token,connection_id,oauth_scopes)
    VALUES(${agentId},${account},'fixture_thread',${token},${connectionId},ARRAY['tweet.write'])`;
  const [run] =
    await sql`INSERT INTO simulation_runs(agent_id,configuration_id,input,actor,origin,status,result,expires_at)
    SELECT agent_id,id,'Publish a thread',${admin},'discovery','completed','{"actions":[],"steps":[]}'::jsonb,now()+interval '1 hour' FROM agent_configurations WHERE agent_id=${agentId} RETURNING id`;
  const [intent] =
    await sql`INSERT INTO action_intents(agent_id,run_id,tool_target_run_id,action_type,idempotency_key,decision,review_status,payload)
    VALUES(${agentId},${run!.id},${run!.id},${X_POST_ACTION},${randomUUID()},'allow','approved',${sql.json({ draft, richDraft: true, connectionId, accountId: account, publicMaterial: '' })}) RETURNING id`;
  const [out] =
    await sql`INSERT INTO outbound_actions(agent_id,intent_id,action_type,status,idempotency_key,body) VALUES(${agentId},${intent!.id},${X_POST_ACTION},'queued',${randomUUID()},${draft}) RETURNING id`;
  const [job] =
    await sql`INSERT INTO jobs(type,payload,status) VALUES(${CHANNEL_OUTBOUND_JOB},${sql.json({ agentId, outboundId: out!.id, intentId: intent!.id })},'pending') RETURNING id`;
  await sql`UPDATE outbound_actions SET job_id=${job!.id} WHERE id=${out!.id}`;
  const writes: string[] = [];
  const provider = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      async (url: Parameters<typeof fetch>[0], opts?: RequestInit) => {
        if (new URL(String(url)).pathname.endsWith('/tweets') && opts?.method === 'POST') {
          const body = JSON.parse(String(opts.body));
          writes.push(body.text);
          if (body.text === 'First segment https://example.org/resource')
            throw new Error('Connection lost after acceptance');
          expect(body.reply).toEqual({ in_reply_to_tweet_id: '880012' });
          return Response.json({ data: { id: '880013' } });
        }
        expect(new URL(String(url)).pathname).toBe('/2/users/' + account + '/tweets');
        return Response.json({
          meta: {},
          data: [
            {
              id: '880012',
              text: 'First segment https://t.co/abc',
              entities: {
                urls: [{ url: 'https://t.co/abc', expanded_url: 'https://example.org/resource' }],
              },
              author_id: account,
              created_at: new Date().toISOString(),
            },
          ],
        });
      },
      { preconnect: fetch.preconnect },
    ),
  );
  try {
    for (let i = 0; i < 3; i++) {
      const pool = await claimJobs({ workerId, types: [CHANNEL_OUTBOUND_JOB], limit: 50 });
      const claimed = pool.find((j) => j.id === job!.id)!;
      for (const other of pool) if (other.id !== claimed.id) await releaseClaim(other.id, workerId);
      const outcome = await processOutboundJob(claimed, signal);
      if (i < 2) {
        expect(outcome?.deferUntil).toBeInstanceOf(Date);
        await releaseClaim(claimed.id, workerId, undefined, new Date(), claimed);
      } else await completeJob(claimed.id, workerId, undefined, claimed);
    }
    expect(writes).toEqual(['First segment https://example.org/resource', 'Second segment']);
    expect(
      (
        await sql`SELECT status,provider_message_id,thread_post_ids FROM outbound_actions WHERE id=${out!.id}`
      )[0],
    ).toMatchObject({
      status: 'sent',
      provider_message_id: '880012',
      thread_post_ids: ['880012', '880013'],
    });
    expect(
      (
        await sql`SELECT outbound_actions FROM usage_counters WHERE agent_id=${agentId} AND period='day'`
      )[0]?.outbound_actions,
    ).toBe(2);
  } finally {
    provider.mockRestore();
  }
});

test('watched trends use provider time, expose evidence, and expire with the last observation', async () => {
  const agentId = await createAgent('Watched hashtags', '#build');
  const now = new Date();
  for (const [index, hours] of [4, 5, 6, 0.1, 0.2, 0.4].entries()) {
    await sql`INSERT INTO source_events(agent_id,provider,provider_event_id,payload,text,provider_created_at)
      VALUES(${agentId},'x',${String(index + 90000)},${sql.json({ discoveryQueries: ['#build'] })},'Observation',${new Date(now.getTime() - hours * 3600000)})`;
  }
  const { observedTrends } = await import('@/lib/runtime/x/trends');
  expect(await observedTrends(agentId, ['#build'], now)).toEqual([
    expect.objectContaining({
      source: 'Watched search',
      topic: '#build',
      example: 'https://x.com/i/web/status/90003',
    }),
  ]);
  expect(await observedTrends(agentId, ['#other'], now)).toEqual([]);
  expect(await observedTrends(agentId, ['#build'], new Date(now.getTime() + 3600000))).toEqual([]);
});

test('following imports pages, proposes cited accounts and serializes approvals for the last slot', async () => {
  const agentId = await createAgent('Following manager', '', 'live');
  const token = randomUUID(),
    secret = process.env.ORBIT_ENCRYPTION_KEY;
  process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
  await sql`update controls set paused=false where id=1`;
  await sql`update agents set approval_tools='["follow"]' where id=${agentId}`;
  const seen: string[] = [];
  let followerScan = 0;
  let confirmsFollower = false;
  let accepted = false;
  const mock = spyOn(globalThis, 'fetch').mockImplementation((async (input, init) => {
    const url = new URL(String(input));
    seen.push((init?.method ?? 'GET') + ' ' + url.pathname);
    if (url.pathname.endsWith('/timelines/reverse_chronological'))
      return Response.json({
        data: [
          { id: '222', text: 'The dataset from @alice and @bob is online.', author_id: '890' },
        ],
        meta: { result_count: 1 },
      });
    if (url.pathname.endsWith('/followers')) {
      followerScan++;
      const users = [
        { id: '777', username: 'existing' },
        ...(followerScan > 1 ? [{ id: '778', username: 'newbie' }] : []),
      ];
      return Response.json({ data: users, meta: { result_count: users.length } });
    }
    if (url.pathname === '/2/users/716532/following' && !init?.method)
      return Response.json(
        url.searchParams.has('pagination_token')
          ? { meta: { result_count: 0 } }
          : {
              data: [{ id: '890', username: 'reporter' }],
              meta: { result_count: 1, next_token: 'older' },
            },
      );
    if (url.pathname === '/2/users/716532')
      return Response.json({ data: { id: '716532', public_metrics: { following_count: 1 } } });
    if (url.pathname.includes('/by/username/')) {
      const username = url.pathname.split('/').at(-1);
      if (username === 'newbie') return Response.json({ data: { id: '778', username } });
      return Response.json({
        data: { id: username === 'alice' ? '41' : '42', username, connection_status: ['none'] },
      });
    }
    if (url.pathname === '/2/users/890' || url.pathname === '/2/users/891')
      return Response.json({
        data: { id: url.pathname.slice(-3), username: 'protected_user', protected: true },
      });
    if (url.pathname === '/2/users/778')
      return Response.json({
        data: {
          id: '778',
          username: 'newbie',
          ...(confirmsFollower ? { protected: false } : { connection_status: [] }),
        },
      });
    if (url.pathname === '/2/users/41' || url.pathname === '/2/users/42')
      return Response.json({
        data: {
          id: url.pathname.slice(-2),
          username: url.pathname.endsWith('41') ? 'alice' : 'bob',
          ...(accepted ? { connection_status: ['following'] } : { protected: false }),
        },
      });
    if (init?.method === 'DELETE') return Response.json({ data: { following: false } });
    if (init?.method === 'POST')
      return Response.json({ data: { following: false, pending_follow: true } });
    throw new Error('Unexpected fixture URL ' + url.pathname);
  }) as typeof fetch);
  try {
    expect(await relationshipStatus('test', '716532', '890', signal)).toHaveProperty(
      'state',
      'following',
    );
    await expect(relationshipStatus('test', '716532', '891', signal)).rejects.toThrow(
      'pending relationship state',
    );
    const encrypted = encryptSecret(xReplySecretSubject(agentId), 'test-following');
    await sql`insert into x_reply_credentials(agent_id,user_id,username,encrypted_token,oauth_scopes) values(${agentId},'716532','agent',${encrypted},array['follows.read','follows.write'])`;
    await sql`update agents set enabled_tools='["social.feed","x.follow","x.unfollow"]' where id=${agentId}`;
    await sql`update agent_configurations set config=jsonb_set(config,'{routines}', '{"x.following":{"enabled":true,"following":{"strategy":"Find primary sources","target":1,"cap":2}}}') where agent_id=${agentId}`;
    await db().transaction((tx) => scheduleFollowing(tx, agentId));
    const [job] = await claimJobs({ workerId, types: ['x.following.review'], limit: 1 });
    expect(await processFollowing(job!, signal)).toHaveProperty('deferUntil');
    expect(await processFollowing(job!, signal)).toBeUndefined();
    expect((await sql`select managed from x_following where agent_id=${agentId}`)[0]?.managed).toBe(
      false,
    );
    const [followersJob] = await claimJobs({ workerId, types: ['x.followers.discover'], limit: 1 });
    const followerEvents = () =>
      sql`select payload from source_events where agent_id=${agentId} and payload ? 'newFollowerIds'`;
    await processFollowing(followersJob!, signal);
    expect(await followerEvents()).toHaveLength(0);
    await processFollowing(followersJob!, signal);
    expect((await followerEvents()).map((row) => row.payload.newFollowerIds)).toEqual([['778']]);
    expect(
      (
        await sql`select count(*)::int as n from x_followers where agent_id=${agentId} and pending_since is not null`
      )[0]?.n,
    ).toBe(0);
    const [run] =
      await sql`insert into simulation_runs(agent_id,configuration_id,input,actor,origin,status,result,expires_at,execution_token)
     select ${agentId},id,'following',${admin},'discovery','running','{"actions":[],"steps":[],"error":null}',now()+interval '2 minutes',${token} from agent_configurations where agent_id=${agentId} returning id`;
    await sql`update source_events set run_id=${run!.id} where agent_id=${agentId} and not (payload ? 'newFollowerIds')`;
    const shared = {
      policy: (await loadPolicyContext(agentId, admin, run!.id))!,
      executionToken: token,
      signal,
      gate: createToolStepGate(20),
      calls: [],
    };
    const observed = new Map<string, { id: string; text: string; authorId?: string }>();
    const context = { toolCallId: 'feed', messages: [], context: {} };
    await feedTools({ ...shared, onPost: (p) => observed.set(p.id, p) }).social_feed!.execute!(
      { provider: 'x' },
      context,
    );
    const tools = followingTools(shared, observed, true, 'Find primary sources');
    const propose = (username: string, postId: string) =>
      tools.x_follow!.execute!(
        { username, reason: 'Published the cited dataset.', postId },
        { ...context, toolCallId: randomUUID() },
      );
    expect(await propose('alice', '999')).toHaveProperty('error');
    expect(await propose('alice', '222')).toHaveProperty('status', 'needs-approval');
    expect(await propose('alice', '222')).toHaveProperty(
      'status',
      'Already reviewed, recently attempted, or awaiting action.',
    );
    expect(await propose('bob', '222')).toHaveProperty('status', 'needs-approval');
    const proposals =
      await sql`select id,payload from action_intents where agent_id=${agentId} and action_type='x.follow'`;
    expect(proposals).toHaveLength(2);
    expect(proposals[0]?.payload.evidence).toBe('https://x.com/i/status/222');
    const results = await Promise.all(
      proposals.map((p) => reviewProposedAction(admin, agentId, p.id, 'approved')),
    );
    expect(results.filter((r) => 'error' in r)).toHaveLength(1);
    expect(results.find((r) => 'error' in r)).toHaveProperty(
      'error',
      'The following cap has been reached.',
    );
    const claimOwn = async () => {
      await sql`update jobs set priority=100000 where type=${CHANNEL_OUTBOUND_JOB} and status='pending' and payload->>'agentId'=${agentId}`;
      return claimXReply(agentId);
    };
    const outbound = await claimOwn();
    await processOutboundJob(outbound, signal);
    await processOutboundJob(outbound, signal);
    expect(seen.filter((s) => s === 'POST /2/users/716532/following')).toHaveLength(1);
    expect(
      (await sql`select state from x_following where agent_id=${agentId} and managed`)[0]?.state,
    ).toBe('pending');
    await completeJob(outbound.id, workerId);
    accepted = true;
    const [managed] =
      await sql`update x_following set state='following' where agent_id=${agentId} and managed returning target_id,username`;
    await sql`update source_events set payload=payload || ${sql.json({ cleanupIds: [managed!.target_id, '890'] })}::jsonb where run_id=${run!.id}`;
    const review = (name: string) =>
      tools[name]!.execute!(
        { username: managed!.username, reason: 'The publication changed its editorial focus.' },
        { ...context, toolCallId: randomUUID() },
      );
    expect(await review('x_keep')).toHaveProperty('status', 'Kept');
    expect(
      (await sql`select reviewed_at from x_following where agent_id=${agentId} and managed`)[0]
        ?.reviewed_at,
    ).toBeTruthy();
    const unfollow = (await review('x_unfollow')) as { intentId: string };
    expect(
      await reviewProposedAction(admin, agentId, unfollow.intentId, 'approved'),
    ).toHaveProperty('message');
    await sql`update x_following set pin_handle=username where agent_id=${agentId} and managed`;
    const blocked = await claimOwn();
    await processOutboundJob(blocked, signal);
    await completeJob(blocked.id, workerId);
    expect(seen.filter((s) => s.startsWith('DELETE '))).toHaveLength(0);
    await sql`update x_following set pin_handle=null where agent_id=${agentId} and managed`;
    const retry = (await review('x_unfollow')) as { intentId: string };
    expect(await reviewProposedAction(admin, agentId, retry.intentId, 'approved')).toHaveProperty(
      'message',
    );
    await processOutboundJob(await claimOwn(), signal);
    expect(seen.filter((s) => s.startsWith('DELETE '))).toHaveLength(1);
    expect(
      await sql`select state from x_following where agent_id=${agentId} and managed`,
    ).toHaveLength(0);
    await sql`update source_events set run_id=null where run_id=${run!.id}`;
    await sql`update source_events set run_id=${run!.id} where agent_id=${agentId} and payload ? 'newFollowerIds'`;
    await sql`update agents set approval_tools='[]' where id=${agentId}`;
    const followBack = await tools.x_follow!.execute!(
      { username: 'newbie', reason: 'A new follower covering the research topic.' },
      { ...context, toolCallId: randomUUID() },
    );
    expect(followBack).toHaveProperty('status', 'allow');
    expect(
      (
        await sql`select payload->>'evidence' as evidence from action_intents where agent_id=${agentId} and payload->>'targetId'='778'`
      )[0]?.evidence,
    ).toBe('Verified new follower');
    const followBackId = (followBack as { intentId: string }).intentId;

    await processOutboundJob(await claimOwn(), signal);
    expect(seen.filter((s) => s === 'POST /2/users/716532/following')).toHaveLength(1);
    expect(
      (await sql`select reason from outbound_actions where intent_id=${followBackId}`)[0]?.reason,
    ).toContain('no longer follows');
    const retryFollow = () =>
      tools.x_follow!.execute!(
        { username: 'newbie', reason: 'Another review of this account.' },
        { ...context, toolCallId: randomUUID() },
      );
    expect(await retryFollow()).toHaveProperty(
      'status',
      'Already reviewed, recently attempted, or awaiting action.',
    );
    await sql`update outbound_actions set completed_at=now()-interval '25 hours' where intent_id=${followBackId}`;
    await sql`insert into x_following_dispatch(intent_id,agent_id,account_id,target_id,action_type) values(${followBackId},${agentId},'716532','778','x.follow')`;
    expect(await retryFollow()).toHaveProperty(
      'status',
      'Already reviewed, recently attempted, or awaiting action.',
    );
    await sql`delete from x_following_dispatch where intent_id=${followBackId}`;
    confirmsFollower = true;
    const automatic = (await retryFollow()) as { status: string; intentId: string };
    expect(automatic.status).toBe('allow');
    await processOutboundJob(await claimOwn(), signal);
    expect(
      (await sql`select status from outbound_actions where intent_id=${automatic.intentId}`)[0]
        ?.status,
    ).toBe('sent');
    expect(seen.filter((s) => s === 'POST /2/users/716532/following')).toHaveLength(2);
  } finally {
    mock.mockRestore();
    if (secret === undefined) delete process.env.ORBIT_ENCRYPTION_KEY;
    else process.env.ORBIT_ENCRYPTION_KEY = secret;
    await sql`update controls set paused=${initialControls!.paused} where id=1`;
  }
});

test('discovery defers a throttled evaluator, refunds the reservation and retries the same run', async () => {
  process.env.OPENROUTER_API_KEY = 'fixture';
  const agentId = await createAgent('Throttled discovery', '*');
  await processDiscoveryPoll({ payload: { agentId } }, signal, {
    adapter: createFixtureXSearchAdapter([FIXTURE_X_REPLY_POST]),
    evaluate: true,
  });
  const [run] = await sql`SELECT id, job_id FROM simulation_runs WHERE agent_id=${agentId}`;
  const claim = async () => {
    const [job] =
      await sql`UPDATE jobs SET status='claimed',claimed_by=${workerId},attempts=attempts+1,
      claimed_at=now(),claim_expires_at=now()+interval '2 minutes' WHERE id=${run!.job_id} AND status='pending' RETURNING claimed_at,attempts`;
    return {
      jobId: run!.job_id,
      workerId,
      lease: { attempts: job!.attempts, claimedAt: job!.claimed_at },
    };
  };
  let calls = 0;
  const inference: ModelCall = async (request) => {
    calls++;
    await request.beforeProviderCall?.(0);
    if (calls === 1)
      throw new RateLimitedInference('OpenRouter evaluator: rate limit (HTTP 429).', 0, 1, '180');
    return {
      decision: { relevant: false, priority: 0, reason: 'No reply needed.', actions: [] },
      inputTokens: 1,
      outputTokens: 1,
      costMicros: 1,
    };
  };
  inference.quote = replyInference.quote;
  const processRun = async () =>
    processSimulationJob({ runId: run!.id }, () => inference, signal, await claim());
  await processRun();
  const [deferred] =
    await sql`SELECT r.status,j.status as job_status,j.available_at>now()+interval '170 seconds' as delayed,
    r.expires_at>j.available_at as fresh, j.payload->>'throttledEndpoint' as endpoint FROM simulation_runs r join jobs j on j.id=r.job_id where r.id=${run!.id}`;
  expect(deferred).toMatchObject({
    status: 'queued',
    job_status: 'pending',
    delayed: true,
    fresh: true,
    endpoint: 'fixture',
  });
  const [usage] =
    await sql`select requests,spend_micros from usage_counters where agent_id=${agentId} and period='day'`;
  expect(Number(usage!.spend_micros)).toBe(0);
  await processRun();
  expect(calls).toBe(1);
  await sql`update agents set discovery_model_retry_at=now() where id=${agentId}`;
  await processRun();
  expect(calls).toBe(2);
  expect((await sql`select status from simulation_runs where id=${run!.id}`)[0]?.status).toBe(
    'completed',
  );
});
