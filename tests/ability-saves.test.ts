import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

const actor = 'ability-saves@example.test';
let origin = true;
mock.module('@/lib/auth', () => ({
  checkOrigin: async () => {
    if (!origin) throw new Error('Invalid request origin');
  },
  requireAdmin: async () => actor,
}));
mock.module('next/cache', () => ({ revalidatePath: () => undefined }));

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
process.env.DATABASE_URL = databaseUrl;
const sql = postgres(databaseUrl);
const { saveActionMode, saveConsentRequirements } = await import('@/actions/policy');
const { saveTregAccess, saveWebResearchAccess } = await import('@/actions/research');
const { saveAgentMcpConnection } = await import('@/actions/mcp');
const { saveBrowserSiteAction } = await import('@/actions/browser');
const { saveTregCaps } = await import('@/actions/treg-catalog');
const { budgetDefaults } = await import('@/lib/budgets');

const lookup = 'treg.write.0123456789abcdef0123456789abcdef';
const otherTools = ['people.search', 'x.reply', lookup];
const approvals = {
  approvalTools: ['x.reply', 'x.post', lookup],
  approvalSpendCents: 1250,
  approvalExpiresAfterHours: 36,
};
const ids: string[] = [];
const connectionIds: string[] = [];
let agentId = '';

beforeEach(async () => {
  origin = true;
  agentId = randomUUID();
  ids.push(agentId);
  const [template] = await sql`SELECT config FROM templates WHERE id='sales'`;
  await sql`INSERT INTO agents(id,name,mission,lifecycle,budgets,enabled_tools,approval_tools,
      approval_spend_cents,approval_expires_after_hours,draft_hold)
    VALUES(${agentId},'Abilities fixture','Fixture','live',${sql.json(budgetDefaults)},
      ${sql.json(otherTools)},${sql.json(approvals.approvalTools)},1250,36,false)`;
  await sql`INSERT INTO agent_configurations(agent_id,version,config,actor) VALUES(${agentId},1,
    ${sql.json({ ...template!.config, name: 'Abilities fixture' })},${actor})`;
});

afterAll(async () => {
  for (const id of ids) {
    await sql`UPDATE agents SET pinned_configuration_id=NULL WHERE id=${id}`;
    await sql`DELETE FROM agent_configurations WHERE agent_id=${id}`;
    await sql`DELETE FROM agents WHERE id=${id}`;
  }
  for (const id of connectionIds) await sql`DELETE FROM mcp_connections WHERE id=${id}`;
  await sql`DELETE FROM audit WHERE actor=${actor}`;
  await sql.end();
});

function form(fields: Record<string, string | string[]>) {
  const data = new FormData();
  data.set('agentId', agentId);
  for (const [name, value] of Object.entries(fields))
    for (const item of [value].flat()) data.append(name, item);
  return data;
}

async function stored() {
  const [agent] = await sql`SELECT * FROM agents WHERE id=${agentId}`;
  const versions = await sql`SELECT version, approval_settings FROM agent_configurations
    WHERE agent_id=${agentId} ORDER BY version DESC`;
  return {
    agent: agent!,
    tools: (agent!.enabled_tools as string[]).toSorted(),
    asks: (agent!.approval_tools as string[]).toSorted(),
    versions: versions.length,
    saved: versions[0]!.approval_settings,
  };
}
const mode = (choice: string, was: string, type = 'browser.submit') =>
  saveActionMode(form({ type, choice, was }));

test('one action changes without touching any other approval rule, permission or limit', async () => {
  expect((await mode('ask', 'off')).error).toBeUndefined();
  let now = await stored();
  expect(now.tools).toEqual([...otherTools, 'browser.submit'].toSorted());
  expect(now.asks).toEqual([...approvals.approvalTools, 'browser.submit'].toSorted());
  expect(now.saved).toMatchObject({ approvalSpendCents: 1250, approvalExpiresAfterHours: 36 });

  expect((await mode('auto', 'ask')).error).toBeUndefined();
  now = await stored();
  expect(now.asks).toEqual(approvals.approvalTools.toSorted());
  expect(now.agent).toMatchObject({ approval_spend_cents: 1250, approval_expires_after_hours: 36 });

  expect((await mode('off', 'auto')).error).toBeUndefined();
  now = await stored();
  expect(now.tools).toEqual(otherTools.toSorted());
  expect(now.asks).toEqual(approvals.approvalTools.toSorted());
});

test('a change made from an outdated page is refused and nothing moves', async () => {
  await mode('ask', 'off');
  const before = await stored();
  expect((await mode('auto', 'off')).error).toContain('another tab');
  expect(await stored()).toEqual(before);
});

test('actions with their own rules cannot be set here', async () => {
  const before = await stored();
  for (const type of ['x.reply', 'x.post', 'email.send', 'email.introduction', 'x.follow', 'nope'])
    expect((await mode('auto', 'off', type)).error).toBe('Choose what the agent may do.');
  expect(await stored()).toEqual(before);
});

test('a paid lookup that changes something can stop asking, but only while it is assigned', async () => {
  expect((await mode('off', 'ask', lookup)).error).toContain('no longer there');
  expect((await mode('auto', 'ask', lookup)).error).toBeUndefined();
  const now = await stored();
  expect(now.asks).toEqual(['x.post', 'x.reply']);
  expect(now.tools).toEqual(otherTools.toSorted());
  const missing = lookup.replace('0123', 'ffff');
  expect((await mode('ask', 'off', missing)).error).toContain('no longer there');
});

test('an agent on an older version does not get a permission its live rules would not ask about', async () => {
  const [first] = await sql`SELECT id FROM agent_configurations WHERE agent_id=${agentId}`;
  await sql`UPDATE agents SET pinned_configuration_id=${first!.id} WHERE id=${agentId}`;
  const result = await mode('ask', 'off');
  expect(result.error).toBeUndefined();
  expect(result.notice).toContain('older');
  const now = await stored();
  expect(now.tools).toEqual(otherTools.toSorted());
  expect(now.asks).toEqual(approvals.approvalTools.toSorted());
  expect(now.saved.approvalTools).toContain('browser.submit');
});

test('a request from another site is refused', async () => {
  origin = false;
  await expect(mode('auto', 'off')).rejects.toThrow('origin');
  origin = true;
  expect((await stored()).tools).not.toContain('browser.submit');
});

test('each part of web research keeps the others', async () => {
  const save = async (fields: Record<string, string | string[]>) => {
    expect((await saveWebResearchAccess(form(fields))).error).toBeUndefined();
  };
  await save({ part: 'tool', tool: 'web.search', enabled: 'true' });
  await save({ part: 'scopes', scopes: 'https://example.com/docs' });
  await save({ part: 'queries', seedQuery: ['agent audit trails'] });
  await save({ part: 'sources', seedSource: ['https://example.com/news'] });
  await save({ part: 'tool', tool: 'web.crawl', enabled: 'true' });
  await save({ part: 'tool', tool: 'web.search', enabled: 'false' });
  const { tools, agent } = await stored();
  expect(tools).toEqual([...otherTools, 'web.crawl'].toSorted());
  expect(agent.web_crawl_scopes).toEqual(['https://example.com/docs']);
  expect(agent.web_research_seeds).toEqual({
    queries: ['agent audit trails'],
    sources: ['https://example.com/news'],
  });
  expect((await saveWebResearchAccess(form({ part: 'tool', tool: 'x.post' }))).error).toBeDefined();
  expect((await saveWebResearchAccess(form({}))).error).toBeDefined();
});

test('one connected tool changes without detaching another', async () => {
  const [first, second] = await Promise.all(
    ['one', 'two'].map(async (name) => {
      const id = randomUUID();
      connectionIds.push(id);
      const [row] =
        await sql`INSERT INTO mcp_connections(id,name,url,transport,tool_allowlist,actor)
        VALUES(${id},${`${name}-${id}`},'https://tools.example.com/mcp','http',${sql.json([
          { name: 'read_a', readOnly: true },
          { name: 'read_b', readOnly: true },
          { name: 'write_c', readOnly: false },
        ])},${actor}) RETURNING updated_at`;
      return { connectionId: id, revision: (row!.updated_at as Date).toISOString() };
    }),
  );
  const attached = async () =>
    Object.fromEntries(
      (
        await sql`SELECT connection_id, tool_names FROM agent_mcp_connections WHERE agent_id=${agentId}`
      ).map((row) => [row.connection_id, row.tool_names]),
    );
  const save = (fields: Record<string, string | string[]>) => saveAgentMcpConnection(form(fields));
  await save({ ...first!, enabled: 'true', toolName: ['read_a', 'read_b'] });
  await save({ ...second!, enabled: 'true', toolName: ['read_a'] });
  await save({ ...second!, toolName: ['read_b'] });
  expect(await attached()).toEqual({
    [first!.connectionId]: ['read_a', 'read_b'],
    [second!.connectionId]: ['read_b'],
  });
  expect(await save({ ...second!, toolName: ['write_c'] })).toHaveProperty('error');
  expect(
    await save({ ...second!, revision: '2020-01-01T00:00:00.000Z', toolName: ['read_a'] }),
  ).toHaveProperty('error');
  await save({ ...second!, enabled: 'false' });
  expect(await attached()).toEqual({ [first!.connectionId]: ['read_a', 'read_b'] });
});

test('one setting of a site keeps the others, and a removed site is not added back', async () => {
  const domain = 'forum.example.com';
  const save = (fields: Record<string, string>) =>
    saveBrowserSiteAction(form({ domain, ...fields }));
  const site = async () =>
    (
      await sql`SELECT home_url, login_url, write_mode, writes_per_hour FROM browser_sites
      WHERE agent_id=${agentId}`
    )[0];
  expect((await save({ writeMode: 'full' })).error).toBe('This site was already removed.');
  await save({
    add: 'on',
    writeMode: 'ask',
    writesPerHour: '4',
    homeUrl: 'https://forum.example.com/new',
    loginUrl: 'https://forum.example.com/login',
  });
  await save({ writeMode: 'full' });
  await save({ writesPerHour: '7' });
  expect(await site()).toEqual({
    home_url: 'https://forum.example.com/new',
    login_url: 'https://forum.example.com/login',
    write_mode: 'full',
    writes_per_hour: 7,
  });
  expect((await save({ writesPerHour: '0' })).error).toBeDefined();
  await save({ homeUrl: 'https://forum.example.com/', loginUrl: '' });
  expect(await site()).toEqual({
    home_url: 'https://forum.example.com/',
    login_url: null,
    write_mode: 'full',
    writes_per_hour: 7,
  });
});

test('the consent rule for X replies survives a change to the others', async () => {
  // The row sends the rule it does not show along with the ones it does.
  await saveConsentRequirements(form({ tool: ['introduce', 'x.reply'] }));
  expect((await stored()).agent.consent_required_tools).toEqual(['introduce', 'x.reply']);
});

test('paid lookups and their limits are saved apart, in dollars', async () => {
  const revision = async () => String((await stored()).agent.tool_access_revision);
  expect(
    (await saveTregAccess(form({ revision: await revision(), tools: ['treg.people.search'] })))
      .error,
  ).toBeUndefined();
  expect(
    (await saveTregCaps(form({ revision: await revision(), day: '2.50', month: '' }))).error,
  ).toBeUndefined();
  const { agent, tools } = await stored();
  expect(agent).toMatchObject({ treg_daily_cents: 250, treg_monthly_cents: null });
  expect(tools).toEqual([...otherTools, 'treg.people.search'].toSorted());
  expect((await saveTregAccess(form({ revision: '9999', tools: [] }))).error).toBeDefined();
});
