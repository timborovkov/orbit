import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';

import './shim-server-only';

import { budgetDefaults } from '@/lib/budgets';
import { db } from '@/lib/db';
import { loadPolicyContext } from '@/lib/policy/gateway';
import { claimJobs, completeJob, failJob, releaseClaim } from '@/lib/queue/jobs';
import { isRetryableInfrastructureError, RetryableInfrastructureError } from '@/lib/runtime/errors';
import { HISTORY_SEARCH } from '@/lib/runtime/memory/types';
import { processOutboundJob } from '@/lib/runtime/outbound/process';
import { CHANNEL_OUTBOUND_JOB } from '@/lib/runtime/outbound/types';
import { publishingHistory } from '@/lib/runtime/routines/history';
import { processPublicationMetrics, PUBLICATION_METRICS_JOB } from '@/lib/runtime/routines/metrics';
import { publishingTools } from '@/lib/runtime/routines/tools';
import { encryptSecret } from '@/lib/runtime/secrets';
import { createToolStepGate } from '@/lib/runtime/tool-steps';
import { processXMentions } from '@/lib/runtime/x/mentions';
import { getXUserToken } from '@/lib/runtime/x/oauth';
import { processXOwnReplies } from '@/lib/runtime/x/own-replies';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { xReplySecretSubject } from '@/lib/runtime/x/reply';
import {
  legacyXReplyKey,
  X_ENGAGE_GRANT,
  X_REPLY_ACTION,
  xReplyKey,
} from '@/lib/runtime/x/reply-input';
import { X_MENTIONS_JOB, X_OWN_REPLIES_JOB } from '@/lib/runtime/x/types';
import { persistGlobalPause } from '@/lib/server/controls-mutations';
import {
  persistApprovalTools,
  persistBudgets,
  persistLifecycle,
} from '@/lib/server/lifecycle-mutations';
import {
  persistChannelGrant,
  recordConsent,
  reviewProposedAction,
} from '@/lib/server/policy-mutations';
import { persistToolExceptions } from '@/lib/server/tool-access-mutations';
import {
  connectXReplyAccount,
  disconnectXReplyAccount,
  finishXOAuth,
  recordXReplyApproval,
  saveXPublicMaterial,
} from '@/lib/server/x-reply-connection';

import xAccountsFixture from './fixtures/x/agent-accounts.json';
import {
  acceptWrites,
  admin,
  type Agent,
  call,
  check,
  consent,
  deliver,
  finish,
  inbox,
  intents,
  mentions,
  newId,
  receiveMention,
  resetXApi,
  seed,
  signal,
  sql,
  start,
  user,
  worker,
  xApi,
  xPost,
} from './x-session-harness';

beforeAll(start);
beforeEach(resetXApi);
afterAll(finish);

async function claimOutbound(agent: Agent) {
  await sql`UPDATE jobs SET available_at=now()-interval '1 second',priority=1000000
    WHERE type=${CHANNEL_OUTBOUND_JOB} AND status IN ('pending','claimed') AND payload->>'agentId'=${agent.id}`;
  const [job] = await claimJobs({ workerId: worker, types: [CHANNEL_OUTBOUND_JOB] });
  expect(job?.payload.agentId).toBe(agent.id);
  return job;
}
const outbound = async (agent: Agent) => {
  const [row] = await sql`SELECT * FROM outbound_actions WHERE agent_id=${agent.id}
    ORDER BY created_at DESC LIMIT 1`;
  return row;
};
test('publishing history rechecks tool access and audits searches on an owned run', async () => {
  const { id: agentId } = await seed();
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
  const unconnected = async (lifecycle = 'shadow') => {
    const { id } = await seed({ lifecycle });
    await sql`DELETE FROM x_reply_credentials WHERE agent_id=${id}`;
    return id;
  };
  const legacy = await unconnected();
  const configured = await unconnected();
  const disabled = await unconnected();
  const paused = await unconnected('paused');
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

const question = 'Which tool keeps a work history?';

/** A Live or Shadow agent with one proposed answer to a mention. */
async function proposed(options: Parameters<typeof seed>[0] & { consented?: boolean } = {}) {
  const { consented = true, ...rest } = options;
  const agent = await seed({ tools: [X_REPLY_ACTION], ...rest });
  const author = newId();
  if (consented) await consent(agent, author);
  const postId = await receiveMention(agent, author, question);
  const { result } = await call(agent, 'x_reply', {
    postId,
    text: 'I can show you how Acme Worklog works.',
    reason: 'Answer the question.',
  });
  const [intent] = await intents(agent);
  acceptWrites(agent, author);
  xApi.requests = [];
  return { agent, author, postId, result, intent };
}
const writes = () => xApi.requests.filter(({ method }) => method === 'POST');

test('a Shadow agent keeps one editable reply that an administrator can approve in Live', async () => {
  const { agent, author, postId, intent } = await proposed({ lifecycle: 'shadow' });
  expect(intent).toMatchObject({ review_status: 'pending', recipients: [`x:${author}`] });
  expect(await reviewProposedAction(admin, agent.id, intent.id, 'approved')).toHaveProperty(
    'error',
  );
  await sql`UPDATE agents SET lifecycle='live' WHERE id=${agent.id}`;
  await call(agent, 'x_reply', { postId, text: 'Another answer.', reason: 'Fixture' });
  expect(await intents(agent)).toHaveLength(1);
  expect(
    await reviewProposedAction(admin, agent.id, intent.id, 'approved', {
      editedPayload: { draft: 'Here is how work history is recorded.' },
    }),
  ).toHaveProperty('message');
  expect(await deliver(agent)).toMatchObject({ status: 'sent', provider: 'x-api' });
  await deliver(agent);
  expect(writes().map(({ body }) => (body as { text: string }).text)).toEqual([
    'Here is how work history is recorded.',
  ]);
});

test('a global pause after approval blocks the reviewed reply before sending', async () => {
  const { agent, intent } = await proposed({ approve: [X_REPLY_ACTION] });
  expect(await reviewProposedAction(admin, agent.id, intent.id, 'approved')).toHaveProperty(
    'message',
  );
  await persistGlobalPause(admin, true);
  try {
    expect(await deliver(agent)).toMatchObject({
      status: 'blocked',
      reason: expect.stringContaining('Global outbound pause'),
    });
  } finally {
    await persistGlobalPause(admin, false);
  }
  expect(writes()).toHaveLength(0);
});

test.each([
  ['global pause', () => persistGlobalPause(admin, true), 'Global outbound pause'],
  [
    'agent grant',
    ({ id }: Agent) => persistChannelGrant(admin, id, X_REPLY_ACTION, false),
    'not enabled',
  ],
  [
    'recipient consent',
    ({ id }: Agent, author: string) =>
      recordConsent({
        actor: admin,
        agentId: id,
        recipient: `x:${author}`,
        scope: X_REPLY_ACTION,
        evidence: 'They asked us to stop.',
        granted: false,
      }),
    'revoked consent',
  ],
  ['lifecycle', ({ id }: Agent) => persistLifecycle(admin, id, 'paused'), 'Agent is paused'],
  [
    'budget',
    ({ id }: Agent) => persistBudgets(admin, id, { ...budgetDefaults, dailyOutboundActions: 0 }),
    'outbound-action cap',
  ],
  [
    'current approval requirements',
    ({ id }: Agent) =>
      persistApprovalTools(admin, id, 1, {
        approvalTools: [X_REPLY_ACTION],
        approvalSpendCents: null,
        approvalExpiresAfterHours: null,
        approvalOnReject: 'continue',
      }),
    'An administrator must review',
  ],
] as const)('queued X delivery rechecks %s', async (_name, change, reason) => {
  const { agent, author } = await proposed();
  const job = await claimOutbound(agent);
  await change(agent, author);
  try {
    await processOutboundJob(job, signal);
    expect(await outbound(agent)).toMatchObject({
      status: 'blocked',
      reason: expect.stringContaining(reason),
    });
  } finally {
    await persistGlobalPause(admin, false);
  }
  expect(writes()).toHaveLength(0);
});

test('a reply requires consent and a real connection', async () => {
  const declined = await proposed({ consented: false });
  expect(declined.result).toMatchObject({ error: 'Refused by policy.' });
  expect(declined.intent).toMatchObject({ review_status: null, decision: 'deny' });
  expect(await deliver(declined.agent)).toBeUndefined();
  const { agent } = await proposed();
  await sql`DELETE FROM x_reply_credentials WHERE agent_id=${agent.id}`;
  expect(await deliver(agent)).toMatchObject({
    status: 'blocked',
    reason: expect.stringContaining('X'),
  });
  expect(writes()).toHaveLength(0);
});

test('confirmed X rate limits can retry and an interrupted write cannot', async () => {
  const { agent, author } = await proposed();
  const accept = xApi.answer;
  xApi.answer = (url, body, method, token) =>
    method === 'POST'
      ? new Response(null, { status: 429, headers: { 'Retry-After': '120' } })
      : accept(url, body, method, token);
  const first = await claimOutbound(agent);
  const limited = await processOutboundJob(first, signal).catch((error: unknown) => error);
  expect(limited).toBeInstanceOf(Error);
  expect(await outbound(agent)).toMatchObject({ status: 'queued' });
  await failJob(first.id, worker, 'HTTP 429');
  acceptWrites(agent, author);
  expect(await deliver(agent)).toMatchObject({ status: 'sent' });
  expect(writes()).toHaveLength(2);

  const interrupted = await proposed();
  const claimed = await claimOutbound(interrupted.agent);
  await sql`UPDATE outbound_actions SET status='sending',dispatch_attempt=${claimed.attempts},dispatched_at=now() WHERE job_id=${claimed.id}`;
  await sql`UPDATE jobs SET claim_expires_at=now()-interval '1 second' WHERE id=${claimed.id}`;
  await processOutboundJob(await claimOutbound(interrupted.agent), signal);
  expect(writes()).toHaveLength(0);
  expect(await outbound(interrupted.agent)).toMatchObject({
    status: 'failed',
    reason: expect.stringContaining('could not be confirmed'),
  });
});

test('a reply queued under the older key still goes out and is not written again', async () => {
  const { agent, postId, intent } = await proposed();
  await sql`UPDATE action_intents SET idempotency_key=${legacyXReplyKey(agent.id, postId)},
    payload=payload-'connectionId' WHERE id=${intent.id}`;
  expect(await deliver(agent)).toMatchObject({ status: 'sent' });
  await call(agent, 'x_reply', { postId, text: 'Again.', reason: 'Fixture' });
  expect(await intents(agent)).toHaveLength(1);
  expect(writes()).toHaveLength(1);
});

test('one reply per post belongs to the account that wrote it', async () => {
  const { agent, author, postId, intent } = await proposed({
    approve: [X_REPLY_ACTION],
    tools: [X_REPLY_ACTION, X_ENGAGE_GRANT],
  });
  await reviewProposedAction(admin, agent.id, intent.id, 'approved');
  const stale = await claimOutbound(agent);
  const identify = xApi.answer;
  const accounts = xAccountsFixture.accounts;
  xApi.answer = (url, body, method, token) =>
    url.pathname === '/2/users/me'
      ? { data: accounts[token as keyof typeof accounts] }
      : identify(url, body, method, token);
  expect(
    await connectXReplyAccount(admin, agent.id, 'fixture-token-replacement', agent.connectionId),
  ).toHaveProperty('message');
  const [replaced] =
    await sql`SELECT connection_id,user_id FROM x_reply_credentials WHERE agent_id=${agent.id}`;
  await recordXReplyApproval(admin, agent.id, replaced.connection_id, true);
  const second = { ...agent, account: replaced.user_id, connectionId: replaced.connection_id };
  // Replying is switched off for a new account until an administrator allows it again.
  expect(await processXMentions(await check(second, X_MENTIONS_JOB), signal)).toBeDefined();
  expect(xApi.requests.filter(({ url }) => url.pathname.endsWith('/mentions'))).toHaveLength(0);
  const [{ enabled_tools: afterSwitch }] =
    await sql`SELECT enabled_tools FROM agents WHERE id=${agent.id}`;
  expect(afterSwitch).not.toContain(X_REPLY_ACTION);
  expect(afterSwitch).not.toContain(X_ENGAGE_GRANT);
  await sql`UPDATE agents SET enabled_tools=enabled_tools || ${sql.json([X_REPLY_ACTION])} WHERE id=${agent.id}`;
  await sql`UPDATE agent_configurations SET config=jsonb_set(config,'{routines,x.public-replies,enabled}','true')
    WHERE agent_id=${agent.id}`;
  xApi.answer = () => ({
    data: [xPost(postId, author, `@orbit_spare ${question}`, mentions(second))],
    includes: { users: [user(author)] },
    meta: {},
  });
  await processXMentions(await check(second, X_MENTIONS_JOB), signal);
  await call(second, 'x_reply', { postId, text: 'From the other account.', reason: 'Fixture' });
  const [, other] = await intents(agent);
  expect(other).toMatchObject({
    idempotency_key: xReplyKey(agent.id, second.account, postId),
    payload: { xUserId: second.account, connectionId: second.connectionId },
  });
  xApi.requests = [];
  acceptWrites(second, author);
  await processOutboundJob(stale, signal);
  const [earlier] =
    await sql`SELECT status,reason FROM outbound_actions WHERE intent_id=${intent.id}`;
  expect(earlier).toMatchObject({
    status: 'blocked',
    reason: expect.stringContaining('different X connection'),
  });
  expect(writes()).toHaveLength(0);
});

const saved = { ...process.env };
afterAll(() => {
  for (const name of ['X_OAUTH_CLIENT_ID', 'X_OAUTH_CLIENT_SECRET'])
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
});

test('X sign-in binds to the administrator session and a token refresh is never guessed', async () => {
  process.env.X_OAUTH_CLIENT_ID = 'fixture-client';
  process.env.X_OAUTH_CLIENT_SECRET = 'fixture-secret';
  const agent = await seed({ tools: [X_POST_ACTION] });
  await sql`DELETE FROM x_reply_credentials WHERE agent_id=${agent.id}`;
  const state = randomUUID();
  await sql`INSERT INTO x_oauth_attempts(agent_id,state_hash,encrypted_verifier,admin_binding,expires_at)
    VALUES(${agent.id},${createHash('sha256').update(state).digest('base64url')},
      ${encryptSecret(`x-oauth:${agent.id}`, 'fixture-pkce-verifier')},'this-session',now()+interval '1 minute')`;
  const scope = 'tweet.read tweet.write users.read offline.access';
  let refresh: () => unknown = () => {
    throw new Error('Unexpected refresh');
  };
  xApi.answer = (url, body) => {
    if (url.pathname === '/2/users/me')
      return { data: xAccountsFixture.accounts['fixture-token-compass'] };
    if (url.pathname === '/2/oauth2/token') {
      if (!String(body).includes('grant_type=authorization_code')) return refresh();
      expect(String(body)).toContain('code_verifier=fixture-pkce-verifier');
      return {
        access_token: 'fixture-token-compass',
        refresh_token: 'compass-refresh',
        expires_in: 1,
        scope,
      };
    }
    return { data: { id: newId() } };
  };
  expect(await finishXOAuth(admin, 'different-session', state, 'fixture-code')).toBeNull();
  expect(await finishXOAuth(admin, 'this-session', state, 'fixture-code')).toEqual({
    agentId: agent.id,
    status: 'connected',
  });
  expect(await finishXOAuth(admin, 'this-session', state, 'fixture-code')).toBeNull();

  expect((await call(agent, 'x_post', { text: xAccountsFixture.postDraft })).result).toMatchObject({
    status: 'queued',
  });
  refresh = () => new Response(null, { status: 429, headers: { 'Retry-After': '120' } });
  const throttled = await claimOutbound(agent);
  const failure = await processOutboundJob(throttled, signal).catch((error: unknown) => error);
  if (!isRetryableInfrastructureError(failure)) throw new Error('Expected a refresh retry');
  expect(failure.retryAt?.getTime()).toBeGreaterThan(Date.now() + 110_000);
  expect(await outbound(agent)).toMatchObject({ status: 'queued', dispatch_attempt: null });
  await failJob(throttled.id, worker, failure.message, undefined, throttled, failure.retryAt);
  await sql`UPDATE x_reply_credentials SET expires_at=now()-interval '1 second' WHERE agent_id=${agent.id}`;
  refresh = () => new Response(null, { status: 503 });
  const unavailable = await claimOutbound(agent);
  await expect(processOutboundJob(unavailable, signal)).rejects.toThrow('temporarily unavailable');
  await failJob(unavailable.id, worker, 'Temporary X token failure', undefined, unavailable);

  let rotations = 0;
  refresh = () => {
    rotations++;
    return {
      access_token: 'fixture-token-rotated',
      refresh_token: 'compass-rotated-refresh',
      expires_in: 7200,
      scope,
    };
  };
  const [delivery, concurrent] = await Promise.all([
    deliver(agent),
    db().transaction((tx) => getXUserToken(tx, agent.id)),
  ]);
  expect(concurrent.token).toBe('fixture-token-rotated');
  expect(delivery).toMatchObject({ status: 'sent' });
  expect(rotations).toBe(1);
  expect(
    xApi.requests.filter(({ url }) => url.pathname === '/2/tweets').map(({ token }) => token),
  ).toEqual(['fixture-token-rotated']);

  const expire = (token: string) =>
    sql`UPDATE x_reply_credentials SET revoked_at=NULL,expires_at=now()-interval '1 second',
      encrypted_refresh_token=${encryptSecret(xReplySecretSubject(agent.id) + ':refresh', token)}
      WHERE agent_id=${agent.id}`;
  const token = () => db().transaction((tx) => getXUserToken(tx, agent.id));
  await expire('revoked-refresh');
  refresh = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
  await token();
  const [revoked] =
    await sql`SELECT revoked_at FROM x_reply_credentials WHERE agent_id=${agent.id}`;
  expect(revoked.revoked_at).toBeInstanceOf(Date);
  // An answer without the next refresh token may have spent the old one.
  await expire('ambiguous-refresh');
  let ambiguous = 0;
  refresh = () => {
    ambiguous++;
    return { access_token: 'possibly-new-token' };
  };
  expect(await token()).toHaveProperty('error');
  expect(await token()).toMatchObject({ error: 'Connect or reconnect the X account.' });
  expect(ambiguous).toBe(1);
});

test('publishing refuses duplicates, uncertain repeats and proposals whose basis changed', async () => {
  const agent = await seed({ tools: [X_POST_ACTION], budgets: { dailyOutboundActions: 100 } });
  let status = 201;
  xApi.answer = () => Response.json({ data: { id: newId() } }, { status });
  const post = async (text: string) => {
    expect((await call(agent, 'x_post', { text })).result).toMatchObject({ status: 'queued' });
    return deliver(agent);
  };
  expect(await post(xAccountsFixture.postDraft)).toMatchObject({
    status: 'sent',
    provider_result: { url: expect.stringContaining('https://x.com/i/web/status/') },
  });
  expect(await post(xAccountsFixture.postDraft)).toMatchObject({
    status: 'blocked',
    reason: expect.stringContaining('Identical text'),
  });
  status = 403;
  expect(await post('Keep changelogs searchable by release date.')).toMatchObject({
    status: 'failed',
    reason: expect.stringContaining('403'),
  });
  status = 503;
  const uncertain = 'Use concise headings to make release notes easier to scan.';
  expect(await post(uncertain)).toMatchObject({
    status: 'failed',
    reason: expect.stringContaining('could not be confirmed'),
  });
  expect(await post(uncertain)).toMatchObject({
    status: 'blocked',
    reason: expect.stringContaining('Identical text'),
  });
  expect(writes()).toHaveLength(3);

  const pending = 'Link each changelog entry to the relevant product documentation.';
  await call(agent, 'x_post', { text: pending });
  const earlier = await claimOutbound(agent);
  await sql`UPDATE outbound_actions SET status='sending',dispatch_attempt=${earlier.attempts},
    dispatched_at=now()-interval '1 second' WHERE job_id=${earlier.id}`;
  expect(await post(pending)).toMatchObject({
    status: 'blocked',
    reason: expect.stringContaining('awaiting confirmation'),
  });

  await call(agent, 'x_post', { text: 'Summarize each release in one sentence.' });
  await saveXPublicMaterial(admin, agent.id, agent.connectionId, 'New public material.');
  expect(await deliver(agent)).toMatchObject({
    status: 'blocked',
    reason: expect.stringContaining('public material changed'),
  });

  await sql`UPDATE agents SET approval_tools='["x.post"]' WHERE id=${agent.id}`;
  const review = async (text: string) => {
    await call(agent, 'x_post', { text });
    return (await intents(agent)).at(-1)!;
  };
  const proposal = await review('Write release notes in everyday language.');
  expect(proposal.review_status).toBe('pending');
  const [guidance] = await sql`
    INSERT INTO agent_configurations(agent_id,version,config,actor,approval_settings)
    SELECT agent_id,version+1,config || '{"instructions":"Apply the revised guidance."}'::jsonb,${admin},approval_settings
    FROM agent_configurations WHERE agent_id=${agent.id} ORDER BY version DESC LIMIT 1 RETURNING id`;
  expect(await reviewProposedAction(admin, agent.id, proposal.id, 'approved')).toHaveProperty(
    'error',
    expect.stringContaining('publishing instructions changed'),
  );
  await sql`UPDATE agent_sessions SET configuration_id=${agent.versionId} WHERE agent_id=${agent.id}`;
  await sql`DELETE FROM agent_configurations WHERE id=${guidance.id}`;
  const connected = await review('Describe the impact of each significant change.');
  expect(await reviewProposedAction(admin, agent.id, connected.id, 'approved')).toHaveProperty(
    'message',
  );
  expect(await disconnectXReplyAccount(admin, agent.id, randomUUID())).toHaveProperty('error');
  await disconnectXReplyAccount(admin, agent.id, agent.connectionId);
  expect(await deliver(agent)).toMatchObject({ status: 'blocked' });
  expect(writes()).toHaveLength(3);
});

test('a reply waits for X to approve automated replies from the account', async () => {
  const { agent } = await proposed();
  await sql`UPDATE x_reply_credentials SET ai_reply_approved_at=NULL,ai_reply_approved_by=NULL WHERE agent_id=${agent.id}`;
  expect(await deliver(agent)).toMatchObject({
    status: 'blocked',
    reason: expect.stringContaining('X approved AI replies'),
  });
});

test('mention checks report failures without provider details and resolve a waiting follow-up', async () => {
  const agent = await seed({ tools: [X_REPLY_ACTION] });
  const author = newId();
  const root = newId();
  const [wait] = await sql`
    INSERT INTO follow_ups(agent_id,source,created_by,subject,due_at,wait_for_event,channel,account_id,conversation_id)
    VALUES(${agent.id},'agent',${admin},'Wait for a new reply',now()+interval '5 minutes','reply','x',${agent.account},${root})
    RETURNING id`;
  const poll = async () => processXMentions(await check(agent, X_MENTIONS_JOB), signal);
  const state = async () => {
    const [row] =
      await sql`SELECT mentions_poll_result,mentions_since_id FROM x_reply_credentials WHERE agent_id=${agent.id}`;
    return row;
  };
  for (const [answer, reason] of [
    [() => Response.json({ secret: 'provider-secret' }, { status: 403 }), 'denied mention access'],
    [() => ({ data: 'provider-secret' }), 'invalid mentions response'],
    [() => ({ meta: { result_count: 0 } }), 'No new mentions.'],
  ] as const) {
    xApi.answer = answer;
    await poll();
    const { mentions_poll_result: result, mentions_since_id: since } = await state();
    expect(result).toContain(reason);
    expect(result).not.toContain('provider-secret');
    expect(since).toBeNull();
  }
  const id = newId();
  xApi.answer = () => ({
    data: [
      xPost(id, author, '@orbit_fixture yes', {
        ...mentions(agent),
        conversation_id: root,
        created_at: new Date().toISOString(),
        in_reply_to_user_id: agent.account,
        referenced_tweets: [{ type: 'replied_to', id: root }],
      }),
    ],
    includes: { users: [user(author)] },
    meta: { result_count: 1 },
  });
  await poll();
  await poll();
  expect(await inbox(agent)).toMatchObject([{ key: `x:${id}` }]);
  const [resolved] = await sql`SELECT f.outcome_kind,s.provider_event_id,s.person_identity_id
    FROM follow_ups f JOIN source_events s ON s.id=f.reply_event_id WHERE f.id=${wait.id}`;
  expect(resolved).toMatchObject({
    outcome_kind: 'reply_received',
    provider_event_id: id,
    person_identity_id: expect.any(String),
  });
});

test('metrics of a published post are recorded once a refused refresh recovers', async () => {
  process.env.X_OAUTH_CLIENT_ID = 'fixture-client';
  process.env.X_OAUTH_CLIENT_SECRET = 'fixture-secret';
  const agent = await seed({ tools: [X_POST_ACTION, X_REPLY_ACTION] });
  xApi.answer = () => ({ data: { id: newId() } });
  await call(agent, 'x_post', { text: xAccountsFixture.postDraft });
  const sent = await deliver(agent);
  await sql`UPDATE jobs SET available_at=now()-interval '1 second',priority=1000000
    WHERE type=${PUBLICATION_METRICS_JOB} AND payload->>'agentId'=${agent.id}`;
  const [job] = await claimJobs({ workerId: worker, types: [PUBLICATION_METRICS_JOB] });
  expect(job.payload.agentId).toBe(agent.id);
  await sql`UPDATE x_reply_credentials SET expires_at=now()-interval '1 minute',
    encrypted_refresh_token=${encryptSecret(xReplySecretSubject(agent.id) + ':refresh', 'metrics-refresh')}
    WHERE agent_id=${agent.id}`;
  let refreshes = 0;
  xApi.answer = (url) => {
    if (url.pathname === '/2/oauth2/token')
      return ++refreshes === 1
        ? new Response(null, { status: 429, headers: { 'Retry-After': '120' } })
        : {
            access_token: 'fixture-token-lantern',
            refresh_token: 'rotated-metrics-refresh',
            expires_in: 7200,
            scope: 'tweet.read tweet.write users.read offline.access',
          };
    return {
      data: {
        id: sent.provider_message_id,
        author_id: agent.account,
        public_metrics: { impression_count: 200, reply_count: 4, like_count: 10, retweet_count: 2 },
      },
    };
  };
  const history = async (id: string) =>
    (await publishingHistory(id, { sentOnly: true, limit: 2 })).actions;
  await expect(processPublicationMetrics(job, signal)).rejects.toThrow(
    RetryableInfrastructureError,
  );
  expect((await history(agent.id))[0]?.metrics).toEqual([]);
  await processPublicationMetrics(job, signal);
  await processPublicationMetrics(job, signal);
  expect(refreshes).toBe(2);
  expect((await history(agent.id))[0]?.metrics).toEqual([
    expect.objectContaining({
      impressions: 200,
      replies: 4,
      replyRate: 0.02,
      engagementRate: 0.08,
    }),
  ]);
  const other = await seed({ tools: [X_POST_ACTION] });
  expect(await history(other.id)).toEqual([]);

  // A failing search for comments waits as long as X asks.
  const comments = await check(agent, X_OWN_REPLIES_JOB);
  xApi.answer = () => new Response(null, { status: 503 });
  const now = Date.now();
  expect((await processXOwnReplies(comments, signal))?.deferUntil.getTime()).toBeGreaterThanOrEqual(
    now + 60_000,
  );
  xApi.answer = () => new Response(null, { status: 429, headers: { 'retry-after': '120' } });
  expect((await processXOwnReplies(comments, signal))?.deferUntil.getTime()).toBeGreaterThanOrEqual(
    now + 120_000,
  );
});

test('thread delivery checkpoints an ambiguous segment, resumes once, and debits each write', async () => {
  const { id: agentId } = await seed();
  await sql`DELETE FROM x_reply_credentials WHERE agent_id=${agentId}`;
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
      const pool = await claimJobs({ workerId: worker, types: [CHANNEL_OUTBOUND_JOB], limit: 50 });
      const claimed = pool.find((j) => j.id === job!.id)!;
      for (const other of pool) if (other.id !== claimed.id) await releaseClaim(other.id, worker);
      const outcome = await processOutboundJob(claimed, signal);
      if (i < 2) {
        expect(outcome?.deferUntil).toBeInstanceOf(Date);
        await releaseClaim(claimed.id, worker, undefined, new Date(), claimed);
      } else await completeJob(claimed.id, worker, undefined, claimed);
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
