import { afterAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import './shim-server-only';

import { budgetDefaults } from '@/lib/budgets';
import { executeSimulation, processSimulationJob } from '@/lib/runtime/execute';
import { openRouterInference } from '@/lib/runtime/openrouter';
import { encryptCredential } from '@/lib/runtime/secrets';
import type { ModelCall } from '@/lib/runtime/simulation';
import { getAdminReplyProgress, reviewChatProposal } from '@/lib/server/admin-chat';
import { createAgentFromTemplate } from '@/lib/server/agents-mutations';

// Disposable PostgreSQL database only. Inference is deliberately mocked, never a live API call.
const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
process.env.DATABASE_URL = databaseUrl;
process.env.APP_URL = 'http://localhost:3000';
process.env.AUTH_DISABLED = 'false';
process.env.ORBIT_ADMIN_EMAIL = 'admin@example.com';
process.env.ORBIT_ADMIN_PASSWORD = 'test-only-password-123456';
process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
const sql = postgres(databaseUrl);
const ids: string[] = [];
const uncapped = { ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null };
afterAll(async () => {
  for (const id of ids) {
    await sql`DELETE FROM policy_decisions WHERE agent_id=${id}`;
    await sql`DELETE FROM action_intents WHERE agent_id=${id}`;
    await sql`DELETE FROM usage_counters WHERE agent_id=${id}`;
    await sql`DELETE FROM evaluation_comparisons WHERE agent_id=${id}`;
    await sql`DELETE FROM evaluation_cases WHERE agent_id=${id}`;
    await sql`DELETE FROM simulation_runs WHERE agent_id=${id}`;
    await sql`DELETE FROM jobs WHERE payload->>'agentId'=${id}`;
    await sql`DELETE FROM agent_credentials WHERE agent_id=${id}`;
    await sql`DELETE FROM agent_configurations WHERE agent_id=${id}`;
    await sql`DELETE FROM agents WHERE id=${id}`;
  }
  await sql.end();
});
test('template profiles are copied into the agent and Playground uses the defaults', async () => {
  const templateId = 'profile-fixture-' + randomUUID();
  const models = {
    defaults: {
      evaluator: { modelId: 'fixture/template-eval' },
      main: { modelId: 'fixture/template-main' },
    },
    overrides: {
      email: { evaluator: { modelId: 'fixture/email-eval' }, main: { maxOutputTokens: 8000 } },
    },
  };
  const [support] = await sql`SELECT config FROM templates WHERE id='support'`;
  await sql`INSERT INTO templates(id, title, config) VALUES (${templateId},'Profile fixture',${sql.json({ ...support!.config, models })})`;
  try {
    const created = await createAgentFromTemplate('test', templateId, {
      name: 'Profile fixture',
      mission: 'Verify defaults',
    });
    if (!created.ok) throw new Error('Could not create an agent from the fixture template.');
    ids.push(created.agentId);
    const [version] =
      await sql`SELECT id, config FROM agent_configurations WHERE agent_id=${created.agentId}`;
    expect(version?.config.models).toEqual(models);
    expect(version?.config).not.toHaveProperty('mainModel');
    await sql`UPDATE templates SET config=config || '{"models":null}'::jsonb WHERE id=${templateId}`;
    await sql`INSERT INTO agent_credentials VALUES (${created.agentId},${encryptCredential(created.agentId, 'profile-fixture')})`;
    await sql`UPDATE agents SET budgets=${sql.json(uncapped)} WHERE id=${created.agentId}`;
    const result = await executeSimulation(
      {
        actor: 'test',
        agentId: created.agentId,
        configurationId: version!.id,
        input: 'Does the agent use the template defaults?',
      },
      () => async () => ({
        decision: {
          relevant: true,
          priority: 0,
          reason: 'Fixture',
          actions: [{ type: 'reply', reason: 'Fixture reply', draft: null }],
        },
        inputTokens: 1,
        outputTokens: 1,
      }),
    );
    expect(result.runId).toBeDefined();
    const [run] = await sql`SELECT result FROM simulation_runs WHERE id=${result.runId!}`;
    expect(run?.result.modelCalls).toMatchObject([
      {
        stage: 'evaluator',
        channel: null,
        profile: { modelId: 'fixture/template-eval', maxOutputTokens: 3000 },
      },
      {
        stage: 'main',
        channel: null,
        profile: { modelId: 'fixture/template-main', maxOutputTokens: 3000 },
      },
    ]);
  } finally {
    await sql`DELETE FROM templates WHERE id=${templateId}`;
  }
});

test('John and Sarah persist independent snapshots and distinct results across new connections', async () => {
  const input = 'I need help choosing the right product and resolving my setup problem.';
  const configurations: string[] = [];
  for (const [name, template] of [
    ['John', 'sales'],
    ['Sarah', 'support'],
  ]) {
    const id = randomUUID();
    ids.push(id);
    const [preset] = await sql`SELECT config FROM templates WHERE id=${template}`;
    const config = { ...preset.config, name, personality: `${name}'s independent voice` };
    await sql`INSERT INTO agents(id,name,mission,budgets) VALUES (${id},${name},${config.mission},${sql.json(uncapped)})`;
    const [version] =
      await sql`INSERT INTO agent_configurations(agent_id,version,config,actor) VALUES (${id},1,${sql.json(config)},'test') RETURNING id`;
    configurations.push(version.id);
    await sql`INSERT INTO agent_credentials VALUES (${id},${encryptCredential(id, `secret-${name}`)})`;
    // Execute in a separate Bun process, then stop it before inspecting history.
    // This exercises the same shared runtime a future worker can call.
    const child = Bun.spawn(
      [
        'bun',
        '--eval',
        `
      import { budgetDefaults } from '@/lib/budgets';
import { executeSimulation, processSimulationJob } from './apps/web/src/lib/runtime/execute';
      const config = ${JSON.stringify(config)};
      const name = ${JSON.stringify(name)};
      const result = await executeSimulation(${JSON.stringify({ agentId: id, configurationId: version.id, actor: 'test', input })}, secret => async request => {
        if (secret !== 'secret-' + name || request.system.includes(secret)) throw new Error('Credential boundary failed');
        return { decision: { relevant: true, priority: 0.8, reason: name + ' evaluated', actions: [{ type: 'reply', reason: config.role, draft: name + ': ' + config.personality }] }, inputTokens: 10, outputTokens: 5 };
      });
      if (result.error) throw new Error(result.error);
      process.exit(0);
    `,
      ],
      { env: { ...process.env, DATABASE_URL: databaseUrl }, stdout: 'pipe', stderr: 'pipe' },
    );
    const exit = await child.exited;
    expect(exit, await new Response(child.stderr).text()).toBe(0);
    // Later revisions must not alter historical run/config binding.
    await sql`INSERT INTO agent_configurations(agent_id,version,config,actor) VALUES (${id},2,${sql.json({ ...config, personality: 'Changed after run' })},'test')`;
  }
  const freshConnection = postgres(databaseUrl);
  try {
    const records =
      await freshConnection`SELECT r.*, c.version, c.config FROM simulation_runs r JOIN agent_configurations c ON c.id=r.configuration_id WHERE r.configuration_id IN ${sql(configurations)} ORDER BY c.config->>'name'`;
    expect(records).toHaveLength(2);
    expect(records.map((r) => r.status)).toEqual(['completed', 'completed']);
    expect(records.every((r) => r.input === input && r.version === 1)).toBe(true);
    expect(records[0].result.actions[0].draft).not.toBe(records[1].result.actions[0].draft);
    expect(JSON.stringify(records)).not.toContain('secret-');
    expect(records[0].result.steps).toHaveLength(2);
    const mismatch = await executeSimulation({
      agentId: ids[0],
      configurationId: configurations[1],
      actor: 'test',
      input,
    });
    expect('error' in mismatch).toBe(true);
  } finally {
    await freshConnection.end();
  }
});
test('missing keys, interruption recovery and concurrent claims are durable', async () => {
  const id = randomUUID();
  ids.push(id);
  await sql`INSERT INTO agents(id,name,mission,budgets) VALUES (${id},'Test','Test',${sql.json(uncapped)})`;
  const [v] =
    await sql`INSERT INTO agent_configurations(agent_id,version,config,actor) SELECT ${id},1,config,'test' FROM templates WHERE id='support' RETURNING id`;
  const params = { agentId: id, configurationId: v.id, actor: 'test', input: 'Question' };
  delete process.env.OPENROUTER_API_KEY;
  await executeSimulation(params);
  const [failure] = await sql`SELECT * FROM simulation_runs WHERE agent_id=${id}`;
  expect(failure.status).toBe('failed');
  await sql`INSERT INTO simulation_runs(agent_id,configuration_id,input,result,actor,expires_at) VALUES (${id},${v.id},'interrupted',${sql.json({ steps: [], actions: [], error: null })},'test',now()-interval '1 minute')`;
  await executeSimulation(params);
  const [interrupted] =
    await sql`SELECT * FROM simulation_runs WHERE agent_id=${id} AND input='interrupted'`;
  expect(interrupted.status).toBe('interrupted');
  await sql`INSERT INTO agent_credentials VALUES (${id},${encryptCredential(id, 'secret')})`;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const first = executeSimulation(params, () => async () => {
    entered();
    await gate;
    return {
      decision: { relevant: false, priority: 0, reason: 'skip', actions: [] },
      inputTokens: 0,
      outputTokens: 0,
    };
  });
  await started;
  try {
    const blocked = await executeSimulation(params);
    expect('error' in blocked && blocked.error).toContain('concurrency limit');
  } finally {
    release();
    await first;
  }
});

test('environment OpenRouter default works without encryption or an agent credential', async () => {
  const id = randomUUID();
  ids.push(id);
  await sql`INSERT INTO agents(id,name,mission,budgets) VALUES (${id},'EnvDefault','Use env key',${sql.json(uncapped)})`;
  const [v] =
    await sql`INSERT INTO agent_configurations(agent_id,version,config,actor) SELECT ${id},1,config,'test' FROM templates WHERE id='blank' RETURNING id`;
  const previousEncryption = process.env.ORBIT_ENCRYPTION_KEY;
  const previousOpenRouter = process.env.OPENROUTER_API_KEY;
  delete process.env.ORBIT_ENCRYPTION_KEY;
  process.env.OPENROUTER_API_KEY = 'env-default-simulation-secret';
  try {
    const result = await executeSimulation(
      { agentId: id, configurationId: v.id, actor: 'test', input: 'Hello from env default' },
      (secret) => async () => {
        if (secret !== 'env-default-simulation-secret') throw new Error('Expected env key');
        return {
          decision: { relevant: false, priority: 0, reason: 'skip', actions: [] },
          inputTokens: 1,
          outputTokens: 1,
        };
      },
    );
    expect('error' in result).toBe(false);
    const [run] = await sql`SELECT status, result FROM simulation_runs WHERE agent_id=${id}`;
    expect(run.status).toBe('completed');
    expect(JSON.stringify(run)).not.toContain('env-default-simulation-secret');
  } finally {
    if (previousEncryption) process.env.ORBIT_ENCRYPTION_KEY = previousEncryption;
    else delete process.env.ORBIT_ENCRYPTION_KEY;
    if (previousOpenRouter) process.env.OPENROUTER_API_KEY = previousOpenRouter;
    else delete process.env.OPENROUTER_API_KEY;
  }
});

test('DeepSeek defaults migration preserves customized models and saved agent versions', async () => {
  const { readFile } = await import('node:fs/promises');
  const migration = await readFile('apps/web/drizzle/0002_deepseek_defaults.sql', 'utf8');
  const rollback = new Error('Rollback migration verification');
  try {
    await sql.begin(async (tx) => {
      const id = `test-${randomUUID()}`;
      await tx`INSERT INTO templates (id,title,config) VALUES (${id},'Migration test',${tx.json({ mainModel: 'custom/main', evaluatorModel: 'openai/gpt-4.1-nano' })})`;
      const before = await tx`SELECT id,config FROM agent_configurations ORDER BY id`;
      await tx.unsafe(migration);
      const [updated] = await tx`SELECT config,revision FROM templates WHERE id=${id}`;
      expect(updated.config.mainModel).toBe('custom/main');
      expect(updated.config.evaluatorModel).toBe('deepseek/deepseek-v4.1-flash-1017');
      expect(updated.revision).toBe(2);
      expect(await tx`SELECT id,config FROM agent_configurations ORDER BY id`).toEqual(before);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
});

test('optional retrieval falls back to one provider call while keeping recalled evidence', async () => {
  for (const cap of ['requests', 'spend'] as const) {
    const id = randomUUID();
    ids.push(id);
    const budgets =
      cap === 'requests' ? { ...uncapped, dailyRequests: 2 } : { ...uncapped, dailySpendCents: 1 };
    await sql`INSERT INTO agents(id,name,mission,budgets) VALUES (${id},'Retrieval fixture','Help',${sql.json(budgets)})`;
    const [version] =
      await sql`INSERT INTO agent_configurations(agent_id,version,config,actor) SELECT ${id},1,config,'test' FROM templates WHERE id='support' RETURNING id`;
    await sql`INSERT INTO agent_credentials VALUES (${id},${encryptCredential(id, 'fixture-key')})`;
    const message = 'The SSO deadline for the Northstar pilot is Friday.';
    const [prior] = await sql`INSERT INTO simulation_runs
      (agent_id,configuration_id,input,origin,channel,actor,result,expires_at,status)
      VALUES (${id},${version!.id},${message},'channel','fixture-chat','test','{}',now(),'completed') RETURNING id`;
    const [source] =
      await sql`INSERT INTO source_events (agent_id,provider,provider_event_id,payload,text,run_id)
      VALUES (${id},'fixture-chat','previous','{}',${message},${prior!.id}) RETURNING id`;
    const [memory] =
      await sql`INSERT INTO agent_memories (agent_id,subject_kind,subject,topic,identity_key,fact,quote,run_id,source_kind,source_id,source_at)
      VALUES (${id},'project','Northstar pilot','SSO deadline','fixture',${message},${message},${prior!.id},'event',${source!.id},now()) RETURNING id, revision`;
    const stages: string[] = [];
    const toolPricing: boolean[] = [];
    const result = await executeSimulation(
      {
        actor: 'test',
        agentId: id,
        configurationId: version!.id,
        input: 'What is the SSO deadline for the Northstar pilot?',
      },
      () =>
        Object.assign(
          async (request: Parameters<ModelCall>[0]) => {
            stages.push(request.stage!);
            const canSearch = cap === 'requests' && request.stage === 'evaluator';
            expect(Object.keys(request.tools ?? {})).toEqual(canSearch ? ['search_memory'] : []);
            expect(request.system.includes('Use the retrieval tools available')).toBe(canSearch);
            expect(JSON.parse(request.input).untrustedMemories).toMatchObject([{ fact: message }]);
            return {
              decision: {
                relevant: true,
                priority: 1,
                reason: 'Help with the pilot',
                actions: [{ type: 'reply', reason: 'Reply', draft: null }],
                ...(request.stage === 'main'
                  ? { answer: 'Friday.', citations: [], memoryCitations: [1] }
                  : {}),
              },
              inputTokens: 1,
              outputTokens: 1,
              costMicros: 2_000,
            };
          },
          {
            quote: async (
              _model: string,
              _signal: AbortSignal,
              options?: { requireTools?: boolean },
            ) => {
              toolPricing.push(Boolean(options?.requireTools));
              return {
                endpoint: 'fixture',
                upperBoundMicros: 6_000,
                maxPrice: { prompt: 1, completion: 1, request: 0 },
              };
            },
          },
        ),
    );
    expect(stages).toEqual(['evaluator', 'main']);
    expect(toolPricing).toEqual(cap === 'spend' ? [true, false, true, false] : []);
    if (!result.runId) throw new Error('Expected an admitted run.');
    const [run] = await sql`SELECT status,result FROM simulation_runs WHERE id=${result.runId}`;
    expect(run).toMatchObject({
      status: 'completed',
      result: {
        memory: [memory!],
        steps: [
          { stage: 'evaluator' },
          { stage: 'main', decision: { answer: 'Friday.', memoryCitations: [1] } },
        ],
      },
    });
    const [day] =
      await sql`SELECT requests,spend_micros FROM usage_counters WHERE agent_id=${id} AND period='day'`;
    expect(day).toMatchObject({ requests: 2, spend_micros: '4000' });
  }
});

test('admin chat answers follow-ups with private history and agent-scoped decisions under one request per turn', async () => {
  const agentId = randomUUID();
  const actor = `chat-admin-${agentId}`;
  const turnIds: string[] = [];
  ids.push(agentId);
  await sql`INSERT INTO agents(id,name,mission,budgets,enabled_tools) VALUES (${agentId},'Advisor','Help',${sql.json(uncapped)},'["knowledge.search","web.search"]')`;
  const [version] =
    await sql`INSERT INTO agent_configurations(agent_id,version,config,actor) SELECT ${agentId},1,config || '{"name":"Advisor"}'::jsonb,${actor} FROM templates WHERE id='support'  RETURNING id`;
  await sql`INSERT INTO agent_credentials VALUES (${agentId},${encryptCredential(agentId, 'private-test-key')})`;
  const initial = { steps: [], actions: [], error: null };
  const [source] =
    await sql`INSERT INTO simulation_runs(agent_id,configuration_id,input,result,actor,status,expires_at) VALUES
    (${agentId},${version.id},'customer requested a demo',${sql.json(initial)},'test','completed',now()) RETURNING id`;
  await sql`INSERT INTO simulation_runs(agent_id,configuration_id,input,origin,result,actor,status,expires_at) VALUES
    (${agentId},${version.id},'other private conversation','admin_chat',${sql.json(initial)},'other-admin','completed',now())`;
  let calls = 0;
  for (const question of [`Explain run ${source.id}`, 'What change would help?']) {
    const [turn] =
      await sql`INSERT INTO simulation_runs(agent_id,configuration_id,input,origin,result,actor,expires_at) VALUES
      (${agentId},${version.id},${question},'admin_chat',${sql.json(initial)},${actor},now()+interval '5 minutes') RETURNING id`;
    turnIds.push(turn.id);
    const captured: Parameters<ModelCall>[0][] = [];
    await processSimulationJob({ runId: turn.id }, () => async (request) => {
      captured.push(request);
      await request.onAnswerPreview?.('Adjust');
      expect(await getAdminReplyProgress(agentId, actor, turn.id)).toEqual({
        status: 'running',
        text: 'Adjust',
      });
      expect(await getAdminReplyProgress(agentId, 'other-admin', turn.id)).toBeNull();
      expect(await getAdminReplyProgress(randomUUID(), actor, turn.id)).toBeNull();
      return {
        decision: {
          relevant: true,
          actions: [],
          priority: 0,
          reason: 'Answered',
          answer: 'Adjust Engagement criteria.',
          citations: [],
          configChanges: [{ field: 'engagementCriteria', value: 'Prioritize demo requests.' }],
        },
        inputTokens: 10,
        outputTokens: 5,
      };
    });
    expect(captured).toHaveLength(1);
    const [request] = captured;
    expect(request.stage).toBe('main');
    expect(request.adminChat).toBe(true);
    if (calls === 0) expect(request.tools).toHaveProperty('web_search');
    else expect(request.tools).not.toHaveProperty('web_search');
    expect(request.actionTypes).toEqual([]);
    expect(request.input).not.toContain('other private conversation');
    expect(request.input).not.toContain('private-test-key');
    const context = JSON.parse(request.input).context;
    expect(context.runs.map((run: { id: string }) => run.id)).toEqual([source.id]);
    expect(context.conversation).toHaveLength(calls);
    if (calls === 0)
      await sql`UPDATE agents SET tool_exceptions='[{"tool":"web.search","flow":"admin_chat"}]' WHERE id=${agentId}`;
    calls += 1;
    if (calls === 2) expect(context.conversation[0].answer).toBe('Adjust Engagement criteria.');
    const [saved] = await sql`SELECT result,status FROM simulation_runs WHERE id=${turn.id}`;
    expect(saved.status).toBe('completed');
    expect(saved.result.actions).toEqual([]);
    expect(saved.result.steps[0].decision.configChanges).toEqual([
      { field: 'engagementCriteria', value: 'Prioritize demo requests.' },
    ]);
    expect(saved.result.steps[0].decision.answer).toBe('Adjust Engagement criteria.');
  }
  const [usage] =
    await sql`SELECT requests FROM usage_counters WHERE agent_id=${agentId} AND period='day'`;
  expect(usage.requests).toBe(2);
  expect(await sql`SELECT id FROM action_intents WHERE agent_id=${agentId}`).toHaveLength(0);
  expect(await sql`SELECT id FROM agent_configurations WHERE agent_id=${agentId}`).toHaveLength(1);
  expect(await reviewChatProposal('other-admin', agentId, turnIds[0], 'approve')).toHaveProperty(
    'error',
  );
  expect(await reviewChatProposal(actor, agentId, source.id, 'approve')).toHaveProperty('error');
  const approve = () => reviewChatProposal(actor, agentId, turnIds[0], 'approve');
  const reviews = await Promise.all([approve(), approve()]);
  expect(reviews[0]).toEqual(reviews[1]);
  const versions =
    await sql`SELECT version,config,actor FROM agent_configurations WHERE agent_id=${agentId} ORDER BY version`;
  expect(versions).toHaveLength(2);
  expect(versions[1]).toMatchObject({
    version: 2,
    actor,
    config: { ...versions[0].config, engagementCriteria: 'Prioritize demo requests.' },
  });
  const [receipt] =
    await sql`SELECT result->'configReview' AS receipt FROM simulation_runs WHERE id=${turnIds[0]}`;
  expect(receipt.receipt).toEqual({ status: 'applied', version: 2 });
  expect(await reviewChatProposal(actor, agentId, turnIds[1], 'approve')).toHaveProperty('error');
  await reviewChatProposal(actor, agentId, turnIds[1], 'dismiss');
  expect(await reviewChatProposal(actor, agentId, turnIds[1], 'approve')).toEqual({
    message: 'Proposal dismissed.',
  });
  expect(await sql`SELECT id FROM agent_configurations WHERE agent_id=${agentId}`).toHaveLength(2);
  expect(await sql`DELETE FROM audit WHERE actor=${actor} RETURNING id`).toHaveLength(1);
});

test('admin chat moves a refused stream to another provider under one reservation', async () => {
  const decision = {
    relevant: true,
    priority: 0,
    reason: 'Answered',
    actions: [],
    answer: 'Reply ready.',
    citations: [],
    tregCitations: [],
    webCitations: [],
    configChanges: [],
  };
  const endpoint = (tag: string, price: string) => ({
    tag,
    context_length: 100_000,
    max_completion_tokens: 10_000,
    supported_parameters: ['max_tokens', 'structured_outputs', 'tools'],
    pricing: { prompt: price, completion: price },
  });
  const cases = [
    // The second provider costs more, so the held reservation has to be topped up.
    { refusing: ['cheap'], spendCents: 500, tried: ['cheap/prime', 'dear/us'], spend: '700' },
    { refusing: ['cheap', 'dear'], spendCents: 500, tried: ['cheap/prime', 'dear/us'], spend: '0' },
    // The dearer provider does not fit under the cap.
    { refusing: ['cheap'], spendCents: 15, tried: ['cheap/prime'], spend: '0' },
  ];
  for (const { refusing, spendCents, tried, spend } of cases) {
    const agentId = randomUUID();
    ids.push(agentId);
    const budgets = { ...uncapped, dailySpendCents: spendCents };
    await sql`INSERT INTO agents(id,name,mission,budgets,enabled_tools) VALUES (${agentId},'Advisor','Help',${sql.json(budgets)},'[]')`;
    const [version] =
      await sql`INSERT INTO agent_configurations(agent_id,version,config,actor) SELECT ${agentId},1,config || '{"name":"Advisor"}'::jsonb,'test' FROM templates WHERE id='support' RETURNING id`;
    await sql`INSERT INTO agent_credentials VALUES (${agentId},${encryptCredential(agentId, 'private-test-key')})`;
    const [turn] =
      await sql`INSERT INTO simulation_runs(agent_id,configuration_id,input,origin,result,actor,expires_at) VALUES
      (${agentId},${version!.id},'Reply ready','admin_chat',${sql.json({ steps: [], actions: [], error: null })},'test',now()+interval '5 minutes') RETURNING id`;
    const pinned: string[] = [];
    const transport = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/endpoints'))
        return Response.json({
          data: {
            endpoints: [endpoint('cheap/prime', '0.000001'), endpoint('dear/us', '0.000002')],
          },
        });
      const [tag] = JSON.parse(String(init?.body)).provider.only;
      pinned.push(tag);
      const chunk = refusing.includes(tag.split('/')[0])
        ? { choices: [], error: { code: 400, message: 'private provider text' } }
        : {
            choices: [
              { index: 0, delta: { content: JSON.stringify(decision) }, finish_reason: 'stop' },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.0007 },
          };
      return new Response(
        `data: ${JSON.stringify({ id: 'fixture', model: 'fixture', ...chunk })}\n\ndata: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    }) as typeof fetch;
    await processSimulationJob({ runId: turn!.id }, (key) => openRouterInference(key, transport));
    expect(pinned).toEqual(tried);
    const answered = spend !== '0';
    const [run] = await sql`SELECT status,result FROM simulation_runs WHERE id=${turn!.id}`;
    expect(run!.status).toBe(answered ? 'completed' : 'failed');
    expect(run!.result.error).toBe(
      answered
        ? null
        : `OpenRouter main: request rejected (HTTP 400, ${tried.at(-1)!.split('/')[0]}).`,
    );
    if (answered) {
      expect(run!.result.steps[0].decision.answer).toBe('Reply ready.');
      expect(run!.result.providerDispatches).toEqual({ main: 1 });
      expect(run!.result.modelCalls).toHaveLength(1);
    }
    expect(JSON.stringify(run!.result)).not.toContain('private provider text');
    const [usage] =
      await sql`SELECT requests,spend_micros FROM usage_counters WHERE agent_id=${agentId} AND period='day'`;
    expect(usage).toMatchObject({ requests: answered ? 1 : 0, spend_micros: spend });
  }
});

test('a provider that refused the evaluator is still used for the main stage', async () => {
  const agentId = randomUUID();
  ids.push(agentId);
  await sql`INSERT INTO agents(id,name,mission,budgets,enabled_tools) VALUES (${agentId},'Advisor','Help',${sql.json({ ...uncapped, dailySpendCents: 500 })},'[]')`;
  const [version] =
    await sql`INSERT INTO agent_configurations(agent_id,version,config,actor) SELECT ${agentId},1,config || '{"name":"Advisor"}'::jsonb,'test' FROM templates WHERE id='support' RETURNING id`;
  await sql`INSERT INTO agent_credentials VALUES (${agentId},${encryptCredential(agentId, 'private-test-key')})`;
  const [turn] =
    await sql`INSERT INTO simulation_runs(agent_id,configuration_id,input,origin,result,actor,expires_at) VALUES
    (${agentId},${version!.id},'Can you help?','playground',${sql.json({ steps: [], actions: [], error: null })},'test',now()+interval '5 minutes') RETURNING id`;
  const pinned: string[] = [];
  const transport = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/endpoints'))
      return Response.json({
        data: {
          endpoints: ['0.000001', '0.000002'].map((price, index) => ({
            tag: index ? 'dear' : 'cheap',
            context_length: 100_000,
            max_completion_tokens: 10_000,
            supported_parameters: ['max_tokens', 'structured_outputs', 'tools'],
            pricing: { prompt: price, completion: price },
          })),
        },
      });
    pinned.push(JSON.parse(String(init?.body)).provider.only[0]);
    if (pinned.length === 1)
      return Response.json({ error: { code: 400, message: 'refused' } }, { status: 400 });
    const decision = {
      relevant: true,
      priority: 1,
      reason: 'Relevant',
      actions: [{ type: 'reply', reason: 'Asked', draft: null }],
    };
    return Response.json({
      id: 'fixture',
      model: 'fixture',
      choices: [
        {
          index: 0,
          finish_reason: 'stop',
          message: { role: 'assistant', content: JSON.stringify(decision) },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.0005 },
    });
  }) as typeof fetch;
  await processSimulationJob({ runId: turn!.id }, (key) => openRouterInference(key, transport));
  expect(pinned).toEqual(['cheap', 'dear', 'cheap']);
  const [run] = await sql`SELECT status,result FROM simulation_runs WHERE id=${turn!.id}`;
  expect(run).toMatchObject({ status: 'completed', result: { error: null } });
  const [usage] =
    await sql`SELECT requests,spend_micros FROM usage_counters WHERE agent_id=${agentId} AND period='day'`;
  expect(usage).toMatchObject({ requests: 2, spend_micros: '1000' });
});
