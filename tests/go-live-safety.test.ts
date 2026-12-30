import { afterAll, beforeAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { completeTry } from './completed-try';
import { heldMission } from './session-harness';
import './shim-server-only';

import { db } from '@/lib/db';
import { normalizeMcpAllowlist } from '@/lib/mcp-allowlist';
import { authorizeAction, loadPolicyContext } from '@/lib/policy/gateway';
import { runAsPrincipal } from '@/lib/principal';
import { pruneBrowserScreenshots } from '@/lib/runtime/browser/store';
import { bindBrowserSubmit, browserFollowExists } from '@/lib/runtime/browser/submit';
import { pinMcpTools } from '@/lib/runtime/mcp';
import { X_DISCOVERY_ROUTINE } from '@/lib/runtime/routines/settings';
import { X_ENGAGE_GRANT, X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { addDoNotContact, removeDoNotContact } from '@/lib/server/do-not-contact';
import { liveBlocker, persistArchived, persistLifecycle } from '@/lib/server/lifecycle-mutations';
import { persistMcpConnection } from '@/lib/server/mcp-mutations';
import { persistRoutineSetting } from '@/lib/server/routine-mutations';
import { persistConfigurationSection } from '@/lib/server/workspace-mutations';

const databaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgres://orbit:orbit_dev@127.0.0.1:5432/orbit_test';
if (!new URL(databaseUrl).pathname.endsWith('/orbit_test')) throw new Error('Use orbit_test.');
process.env.DATABASE_URL = databaseUrl;
process.env.ORBIT_ENCRYPTION_KEY ??= 'a'.repeat(64);
const sql = postgres(databaseUrl);
const tag = randomUUID().slice(0, 8);
const actor = `go-live-${tag}@example.test`;
const agents: string[] = [];
let paused = true;

beforeAll(async () => {
  const [controls] = await sql`select paused from controls where id = 1`;
  paused = controls.paused;
  await sql`update controls set paused = false where id = 1`;
});

afterAll(async () => {
  await sql`update controls set paused = ${paused} where id = 1`;
  for (const id of agents) {
    await sql`delete from outbound_actions where agent_id = ${id}`;
    await sql`delete from policy_decisions where agent_id = ${id}`;
    await sql`delete from action_intents where agent_id = ${id}`;
    await sql`delete from x_following where agent_id = ${id}`;
    await sql`delete from browser_steps where agent_id = ${id}`;
    await sql`delete from evaluation_comparisons where agent_id = ${id}`;
    await sql`delete from evaluation_cases where agent_id = ${id}`;
    await sql`delete from simulation_runs where agent_id = ${id}`;
    await sql`delete from agent_configurations where agent_id = ${id}`;
    await sql`delete from browser_accounts where agent_id = ${id}`;
    await sql`delete from jobs where payload->>'agentId' = ${id}`;
    await sql`delete from agents where id = ${id}`;
  }
  await sql`delete from mcp_connections where actor = ${actor}`;
  await sql`delete from do_not_contact where actor = ${actor}`;
  await sql`delete from audit where actor = ${actor}`;
  await sql.end();
});

async function agent(lifecycle = 'shadow') {
  const id = randomUUID();
  agents.push(id);
  await sql`insert into agents (id, name, mission, lifecycle, enabled_tools)
    values (${id}, ${`Go-live fixture ${id}`}, 'Test safety.', ${lifecycle}, '["x.post"]')`;
  await sql`insert into agent_configurations (agent_id, version, config, actor)
    select ${id}, 1, config || '{"name":"Go-live fixture"}', ${actor} from templates where id = 'support'`;
  return id;
}

const audits = async () =>
  (await sql<{ action: string }[]>`select action from audit where actor = ${actor}`).map(
    ({ action }) => action,
  );

test('an agent goes live only once the version it would run has been tried to the end', async () => {
  const id = await agent();
  const refused = { error: expect.stringContaining('has not been checked') };
  expect(await persistLifecycle(actor, id, 'live')).toEqual(refused);
  const checked = await completeTry(sql, id);
  // A try that stopped in the middle of a step shows nothing, whatever its status.
  await sql`insert into session_tool_calls (session_id, seq, position, call_id, tool, input, status)
    values (${checked}, 1, 0, 'call_0', 'web_read', '{}', 'done')`;
  expect(await persistLifecycle(actor, id, 'live')).toEqual(refused);
  // Choosing to wait is an end.
  await sql`update session_tool_calls set tool = 'sleep' where session_id = ${checked}`;
  expect(await liveBlocker(db(), id)).toBeNull();

  // A newer version starts unchecked.
  await sql`insert into agent_configurations (agent_id, version, config, actor)
    select agent_id, 2, config, actor from agent_configurations where agent_id = ${id}`;
  expect(await persistLifecycle(actor, id, 'live')).toEqual(refused);
  await completeTry(sql, id);
  expect(await persistLifecycle(actor, id, 'live')).toHaveProperty('message');
  const [row] = await sql`select lifecycle from agents where id = ${id}`;
  expect(row.lifecycle).toBe('live');
});

test('contacts are added once, audited, and removed only by an administrator', async () => {
  const contact = `Someone-${tag}@Example.test`;
  const recipient = contact.toLowerCase();
  expect(await addDoNotContact(actor, { contact, reason: 'Asked by phone' })).toEqual({
    recipient,
  });
  expect(await addDoNotContact(actor, { contact, reason: 'Again' })).toHaveProperty('error');
  expect(await addDoNotContact(actor, { contact: 'nobody', reason: 'x' })).toHaveProperty('error');
  const operator = { actor, scope: 'operate' } as Parameters<typeof runAsPrincipal>[0];
  await expect(
    runAsPrincipal(operator, () => removeDoNotContact(actor, recipient)),
  ).rejects.toThrow();
  expect(await removeDoNotContact(actor, recipient)).toBe(true);
  expect(await removeDoNotContact(actor, recipient)).toBe(false);
  expect(await audits()).toEqual(
    expect.arrayContaining([
      `Added ${recipient} to the do-not-contact list`,
      `Removed ${recipient} from the do-not-contact list`,
    ]),
  );
});

test('a refusal ends with its cause, but a person’s rejection stays', async () => {
  const id = await agent('paused');
  const idempotencyKey = `go-live:${randomUUID()}`;
  const { sessionId, executionToken } = await heldMission(sql, id);
  const action = {
    type: 'x.post',
    idempotencyKey,
    executionToken,
    payload: { segments: [{ text: 'Hello' }] },
  };
  const attempt = async () =>
    authorizeAction((await loadPolicyContext(id, actor, { sessionId }))!, action);
  const first = await attempt();
  expect(first.decision).toBe('deny');
  await sql`update agents set lifecycle = 'shadow' where id = ${id}`;
  const second = await attempt();
  expect(second.decision).not.toBe('deny');
  expect(second.intentId).toBe(first.intentId!);

  await sql`update action_intents set decision = 'deny', review_status = 'rejected'
    where id = ${first.intentId!}`;
  expect((await attempt()).decision).toBe('deny');
});

test('a follow through the X API and one through the browser are the same follow', async () => {
  const id = await agent('live');
  const handle = `fan_${tag}`;
  await sql`insert into browser_accounts
    (agent_id, site, username, handle, encrypted_password, automation_disclosed)
    values (${id}, 'x', ${`${tag}@example.test`}, ${`own_${tag}`}, 'unused', true)`;
  const follow = () =>
    db().transaction((tx) =>
      bindBrowserSubmit(tx, id, { site: 'x', kind: 'follow', target: `@${handle}` }, randomUUID()),
    );
  const proposed = await follow();
  if ('error' in proposed) throw new Error(proposed.error);
  await sql`insert into x_following (agent_id, account_id, target_id, username, state)
    values (${id}, '1', '2', ${handle.toUpperCase()}, 'following')`;
  expect(await follow()).toEqual({
    error: 'This agent already follows this account through the X API.',
  });

  const exists = () => db().transaction((tx) => browserFollowExists(tx, id, handle.toUpperCase()));
  expect(await exists()).toBe(false);
  await sql`insert into action_intents (agent_id, action_type, payload, idempotency_key, decision)
    values (${id}, 'browser.submit', '{}', ${proposed.candidate.idempotencyKey!}, 'allow')`;
  expect(await exists()).toBe(true);
});

test('old browser screenshots are pruned after the configured days', async () => {
  const id = await agent();
  const session = randomUUID();
  const [step] = await sql<{ id: string }[]>`insert into browser_steps
    (agent_id, session_id, site, purpose, step, action, screenshot_key, created_at)
    values (${id}, ${session}, 'x', 'task', 1, 'open', ${`test/${session}`}, now() - interval '20 days')
    returning id`;
  const key = async () =>
    (await sql`select screenshot_key from browser_steps where id = ${step!.id}`)[0]!.screenshot_key;
  const endpoint = process.env.S3_ENDPOINT;
  delete process.env.S3_ENDPOINT;
  process.env.BROWSER_SCREENSHOT_RETENTION_DAYS = '30';
  try {
    await pruneBrowserScreenshots();
    expect(await key()).toBe(`test/${session}`);
    process.env.BROWSER_SCREENSHOT_RETENTION_DAYS = '7';
    await pruneBrowserScreenshots();
    expect(await key()).toBeNull();
  } finally {
    delete process.env.BROWSER_SCREENSHOT_RETENTION_DAYS;
    if (endpoint) process.env.S3_ENDPOINT = endpoint;
  }
});

test('MCP pins survive a save that omits them, and trusting a tool is audited', async () => {
  const name = `shop-${tag}`;
  const input = {
    name,
    url: 'https://shop.example/mcp',
    transport: 'http' as const,
    headers: [],
    toolAllowlist: [
      { name: 'lookup', readOnly: true },
      { name: 'refund', readOnly: false },
    ],
  };
  const created = await persistMcpConnection(actor, input);
  if (!created.id) throw new Error(created.error);
  const connection = { ...input, id: created.id };
  const pins = async () =>
    Object.fromEntries(
      normalizeMcpAllowlist(
        (await sql`select tool_allowlist from mcp_connections where id = ${created.id!}`)[0]!
          .tool_allowlist,
      )!.map((tool) => [tool.name, tool.fingerprint]),
    );
  const [first, second] = ['a', 'b'].map((digit) => digit.repeat(64)) as [string, string];

  await pinMcpTools({ ...connection, url: 'https://other.example/mcp' }, { lookup: first });
  expect(await pins()).toEqual({ lookup: undefined, refund: undefined });
  await pinMcpTools(connection, { lookup: first });
  await pinMcpTools(connection, { lookup: second });
  expect(await pins()).toEqual({ lookup: first, refund: undefined });

  await persistMcpConnection(actor, input, created.id);
  expect(await pins()).toMatchObject({ lookup: first });
  await persistMcpConnection(
    actor,
    { ...input, toolAllowlist: [{ name: 'lookup', readOnly: true, fingerprint: second }] },
    created.id,
  );
  expect(await pins()).toEqual({ lookup: second });
  expect(await audits()).toEqual(
    expect.arrayContaining([
      `Marked MCP tools on ${name} as having no side effects: lookup`,
      `Accepted changed MCP tools on ${name}: lookup`,
    ]),
  );
});

test('saving one part of the configuration keeps what someone else saved in another', async () => {
  const id = randomUUID();
  await sql`INSERT INTO agents(id,name,mission,budgets) VALUES(${id},'Sections','Old mission','{}')`;
  agents.push(id);
  await sql`INSERT INTO agent_configurations(agent_id,version,config,actor)
    SELECT ${id},1,config || '{"name":"Sections","mission":"Old mission"}'::jsonb,'fixture' FROM templates WHERE id='support'`;
  const save = (section: 'brief' | 'discovery', values: Record<string, string | boolean>) =>
    persistConfigurationSection(actor, id, 1, section, values);
  expect(await save('discovery', { xDiscoveryPaused: true })).toEqual({ version: 2 });
  // This form was opened before version 2, which did not touch the brief.
  expect(await save('brief', { mission: 'New mission' })).toEqual({ version: 3 });
  const [latest] =
    await sql`SELECT config FROM agent_configurations WHERE agent_id=${id} ORDER BY version DESC LIMIT 1`;
  expect(latest!.config).toMatchObject({ mission: 'New mission', xDiscoveryPaused: true });
  // Now the brief itself moved on, so an older copy of it must not win.
  expect(await save('brief', { mission: 'Stale mission' })).toEqual({ changed: true });
});

test('searching asks first or not by its own choice, saved with its searches and permission', async () => {
  const id = randomUUID();
  await sql`INSERT INTO agents(id,name,mission,budgets) VALUES(${id},'Searches','Find people','{}')`;
  agents.push(id);
  await sql`INSERT INTO agent_configurations(agent_id,version,config,actor)
    SELECT ${id},1,config || '{"name":"Searches"}'::jsonb,'fixture' FROM templates WHERE id='support'`;
  const choose = (version: number, choice: 'ask' | 'auto', query: string) =>
    persistRoutineSetting(
      actor,
      id,
      version,
      X_DISCOVERY_ROUTINE,
      {},
      { choice, shared: { xSearchQueries: [query], xSearchQuery: query, xDiscoveryPaused: false } },
    );
  const now = async () => {
    const [agent] = await sql`SELECT enabled_tools, approval_tools FROM agents WHERE id=${id}`;
    return { may: agent!.enabled_tools, asks: agent!.approval_tools };
  };

  expect(await choose(1, 'ask', 'audit trail')).toHaveProperty('message');
  expect((await now()).may).toContain(X_ENGAGE_GRANT);
  // Answering people who wrote to it is a choice of its own.
  expect((await now()).may).not.toContain(X_REPLY_ACTION);
  expect((await now()).asks).toContain(X_ENGAGE_GRANT);
  const [saved] =
    await sql`SELECT config, approval_settings FROM agent_configurations WHERE agent_id=${id} AND version=2`;
  expect(saved!.config).toMatchObject({ xSearchQueries: ['audit trail'], xDiscoveryPaused: false });
  expect(saved!.approval_settings.approvalTools).toContain(X_ENGAGE_GRANT);

  // A form opened before that save must not replace the newer searches.
  expect(await choose(1, 'auto', 'stale query')).toHaveProperty('error');
  expect(await choose(2, 'auto', 'audit trail')).toHaveProperty('message');
  expect((await now()).asks).not.toContain(X_ENGAGE_GRANT);
});

test('archiving stops an agent and cancels its work, and nothing starts it before it is restored', async () => {
  const id = await agent('live');
  await sql`insert into jobs (type, payload) values ('agent.wake', ${sql.json({ agentId: id })})`;
  expect(await persistArchived(actor, id, true)).toHaveProperty('message');
  const state = async () =>
    (
      await sql`select lifecycle, archived_at is not null as archived from agents where id = ${id}`
    )[0];
  expect(await state()).toEqual({ lifecycle: 'stopped', archived: true });
  const [job] = await sql`select status from jobs where payload->>'agentId' = ${id}`;
  expect(job.status).toBe('cancelled');
  // Repeating it changes and records nothing.
  await persistArchived(actor, id, true);
  const name = `Go-live fixture ${id}`;
  expect((await audits()).filter((action) => action === `Archived ${name}`)).toHaveLength(1);

  const refused = { error: expect.stringContaining('archived') };
  for (const next of ['live', 'shadow', 'paused'] as const)
    expect(await persistLifecycle(actor, id, next)).toEqual(refused);
  await expect(
    sql`update agents set lifecycle = 'live' where id = ${id}`.execute(),
  ).rejects.toThrow('archived_agents_are_stopped');
  const operator = { actor, scope: 'operate' } as Parameters<typeof runAsPrincipal>[0];
  await expect(runAsPrincipal(operator, () => persistArchived(actor, id, false))).rejects.toThrow();

  await persistArchived(actor, id, false);
  expect(await state()).toEqual({ lifecycle: 'stopped', archived: false });
  expect(await persistLifecycle(actor, id, 'shadow')).toHaveProperty('message');
  expect(await audits()).toContain(`Restored ${name}`);
});
