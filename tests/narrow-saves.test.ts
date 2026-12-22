import { afterAll, beforeEach, expect, mock, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

import postgres from 'postgres';

const actor = 'narrow-saves@example.test';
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
const { saveApprovalTools } = await import('@/actions/policy');
const { updateVersionRef } = await import('@/actions/version-refs');
const { saveConfiguration, saveTemplate } = await import('@/actions/workspace');
const { approvalLimitFields, approvalValues } = await import('@/app/approval-values');
const { templateValues } = await import('@/app/template-values');
const { briefValues } = await import('@/lib/brief-texts');
const { budgetDefaults } = await import('@/lib/budgets');
const { withChanges } = await import('@/lib/form-values');
const { configSchema } = await import('@/lib/runtime/config');
const { getTemplates } = await import('@/lib/server/workspace-queries');
const { versionHistory } = await import('@/lib/server/version-refs');

const approvals = {
  approvalTools: ['x.reply', 'x.post'],
  approvalSpendCents: 1250,
  approvalExpiresAfterHours: 36,
};
const agents: string[] = [];
const templateId = `narrow-saves-${randomUUID()}`;
let agentId = '';

beforeEach(async () => {
  origin = true;
  agentId = randomUUID();
  agents.push(agentId);
  const [template] = await sql`SELECT config FROM templates WHERE id='sales'`;
  await sql`INSERT INTO agents(id,name,mission,lifecycle,budgets,approval_tools,
      approval_spend_cents,approval_expires_after_hours,draft_hold)
    VALUES(${agentId},'Narrow','Fixture','live',${sql.json(budgetDefaults)},
      ${sql.json(approvals.approvalTools)},1250,36,false)`;
  await sql`INSERT INTO agent_configurations(agent_id,version,config,actor) VALUES(${agentId},1,
    ${sql.json({
      ...template!.config,
      name: 'Narrow',
      timeZone: 'Europe/Helsinki',
      routines: { 'x.post': { publishingInstructions: 'Post on Mondays.' } },
      xSearchQuerySettings: [{ query: 'a phrase' }],
      xDiscoveryPaused: true,
    })},${actor})`;
});

afterAll(async () => {
  for (const id of agents) {
    await sql`UPDATE agents SET pinned_configuration_id=NULL WHERE id=${id}`;
    await sql`DELETE FROM agent_configurations WHERE agent_id=${id}`;
    await sql`DELETE FROM agents WHERE id=${id}`;
  }
  await sql`DELETE FROM templates WHERE id=${templateId}`;
  await sql`DELETE FROM audit WHERE actor=${actor}`;
  await sql.end();
});

const latest = async () =>
  (
    await sql`SELECT id, version, config, approval_settings FROM agent_configurations
      WHERE agent_id=${agentId} ORDER BY version DESC LIMIT 1`
  )[0]!;
function changes(fields: Record<string, string>) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}
const brief = (config: Parameters<typeof briefValues>[0], version: number) => [
  ...Object.entries({ agentId, version: String(version), section: 'brief' }),
  ...briefValues(config),
];

test('one text of the brief is saved as a new version with everything else as it was', async () => {
  const before = await latest();
  const saved = await saveConfiguration(
    withChanges(brief(before.config, 1), ['mission'], changes({ mission: 'A new mission.' })),
  );
  expect(saved).not.toHaveProperty('error');
  const after = await latest();
  expect(after.version).toBe(2);
  expect(configSchema.parse(after.config)).toEqual({
    ...configSchema.parse(before.config),
    mission: 'A new mission.',
  });

  // The same page, still open elsewhere, does not overwrite that.
  const stale = await saveConfiguration(
    withChanges(brief(before.config, 1), ['mission'], changes({ mission: 'Outdated.' })),
  );
  expect(stale).toEqual({ error: expect.stringContaining('changed in another tab') });
  expect((await latest()).version).toBe(2);
});

test('the time zone is cleared only by whoever clears it, and must exist', async () => {
  const { config } = await latest();
  const identity = (timeZone: string, version: number) =>
    saveConfiguration(
      withChanges(
        brief(config, version),
        ['name', 'role', 'timeZone'],
        changes({ name: 'Narrow', role: 'Helper', timeZone }),
      ),
    );
  expect(await identity('Mars/Olympus', 1)).toHaveProperty('error');
  expect((await latest()).version).toBe(1);
  expect(await identity('', 1)).not.toHaveProperty('error');
  const after = await latest();
  expect(after.config.timeZone).toBeUndefined();
  expect(after.config.role).toBe('Helper');
  expect(configSchema.parse(after.config).routines).toEqual(configSchema.parse(config).routines);
});

test('the amount and the waiting time change without changing what asks first', async () => {
  const save = (fields: Record<string, string>, version: number) =>
    saveApprovalTools(
      withChanges(
        approvalValues(agentId, version, approvals),
        approvalLimitFields,
        changes(fields),
      ),
    );
  expect(
    await save({ approvalSpendDollars: '20', approvalExpiresAfterHours: '' }, 1),
  ).not.toHaveProperty('error');
  expect((await latest()).approval_settings).toEqual({
    approvalTools: approvals.approvalTools,
    approvalSpendCents: 2000,
    approvalExpiresAfterHours: null,
  });
  expect(await save({ approvalSpendDollars: '1' }, 1)).toHaveProperty('error');
  expect((await latest()).version).toBe(2);
});

test('one part of a template is saved without dropping what its page does not show', async () => {
  const { config } = await latest();
  const stored = { ...config, name: '' };
  await sql`INSERT INTO templates(id,title,config,revision)
    VALUES(${templateId},'Narrow',${sql.json(stored)},3)`;
  const template = (await getTemplates()).items.find(({ id }) => id === templateId)!;
  const save = (role: string) =>
    saveTemplate(withChanges(templateValues(template), ['role'], changes({ role })));
  expect(await save('Night guard')).not.toHaveProperty('error');
  const [after] = await sql`SELECT config, revision FROM templates WHERE id=${templateId}`;
  expect(after!.revision).toBe(4);
  expect(configSchema.parse({ ...after!.config, name: 'x' })).toEqual({
    ...configSchema.parse({ ...stored, name: 'x' }),
    role: 'Night guard',
  });
  expect(await save('Outdated')).toEqual({ error: expect.stringContaining('another tab') });
});

test('the history says in words what changed, and going back needs the page to be current', async () => {
  const { id: first, config } = await latest();
  await saveConfiguration(
    withChanges(brief(config, 1), ['personality'], changes({ personality: 'Dry.' })),
  );
  const { items } = await versionHistory(agentId, 1);
  expect(items.map(({ version, actor: by, changed }) => [version, by, changed])).toEqual([
    [2, actor, ['Voice']],
    [1, actor, undefined],
  ]);

  const pin = (expected: string) =>
    updateVersionRef(changes({ agentId, target: first, op: 'pin', expected }));
  expect(await pin(first)).toHaveProperty('error');
  expect(await pin('')).toEqual({ message: 'Saved.' });
  const [agent] = await sql`SELECT pinned_configuration_id FROM agents WHERE id=${agentId}`;
  expect(agent!.pinned_configuration_id).toBe(first);
  expect(
    await updateVersionRef(
      changes({ agentId, target: first, op: 'create', expected: '', name: 'not a name' }),
    ),
  ).toHaveProperty('error');
});

test('requests from another site are refused', async () => {
  origin = false;
  const { config } = await latest();
  const form = withChanges(brief(config, 1), []);
  await expect(saveConfiguration(form)).rejects.toThrow('origin');
  await expect(saveTemplate(form)).rejects.toThrow('origin');
  await expect(saveApprovalTools(form)).rejects.toThrow('origin');
  await expect(updateVersionRef(form)).rejects.toThrow('origin');
  expect((await latest()).version).toBe(1);
});
