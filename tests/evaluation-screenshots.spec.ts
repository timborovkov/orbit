import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

import { expect, type Page, test } from '@playwright/test';
import postgres from 'postgres';

import { budgetDefaults } from '@/lib/budgets';
import { closeDb } from '@/lib/db';
import { saveEvaluationCase, startEvaluationComparison } from '@/lib/runtime/evaluation';
import { encryptCredential } from '@/lib/runtime/secrets';

import { agentLinks } from '../apps/web/src/lib/agent-links';
import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { capturePage } from './screenshot';
import { chooseOption } from './workspace-nav';

const databaseUrl = 'postgres://orbit:orbit_dev@127.0.0.1:5432/orbit_test';
process.env.DATABASE_URL = databaseUrl;
process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
const sql = postgres(databaseUrl);
const uncapped = { ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null };

const ARTIFACT_DIRS = (() => {
  const dirs = [path.resolve('test-results/evaluation-artifacts')];
  const cursor = process.env.CURSOR_ARTIFACTS_DIR ?? '/opt/cursor/artifacts';
  try {
    mkdirSync(cursor, { recursive: true });
    dirs.push(cursor);
  } catch {
    // ignore
  }
  for (const dir of dirs) mkdirSync(dir, { recursive: true });
  return dirs;
})();

function artifactPath(name: string) {
  return path.join(ARTIFACT_DIRS[0], name);
}

async function scrollToTop(page: Page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
  });
}

async function screenshotToArtifacts(page: Page, name: string) {
  await scrollToTop(page);
  const primary = artifactPath(name);
  await capturePage(page, primary);
  for (const dir of ARTIFACT_DIRS.slice(1)) {
    copyFileSync(primary, path.join(dir, name));
  }
}

test.beforeEach(async ({ page }) => {
  await truncateWorkspaceFixtures(
    sql,
    'web_citations, web_crawls, agent_firecrawl_credentials, agent_memory_evidence_revisions, agent_memories, person_relationship_notes, person_identity_changes, person_link_rejections, person_contacts, person_identities, people, evaluation_comparisons, evaluation_cases, agent_activity_events, follow_ups, outbound_actions, source_events, email_messages, email_threads, email_mailboxes, knowledge_chunks, knowledge_documents, knowledge_library_grants, knowledge_libraries, recipient_consents, introduction_proposals, policy_decisions, action_intents, usage_counters, simulation_runs, jobs, agent_credentials, x_reply_credentials, agent_configurations, agent_skills, agent_mcp_connections, skills, mcp_connections, sessions, agents, audit, login_attempts',
  );
  await sql`UPDATE controls SET paused=false`;
  await page.goto('/login');
  await page.getByLabel(/^Email/).fill('admin@example.com');
  await page.getByLabel(/^Password/).fill('test-only-password-123456');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
});

test.afterAll(async () => {
  await closeDb();
  await sql.end();
});

async function seedComparisonFixture() {
  const [agent] = await sql`
    INSERT INTO agents(name, mission, lifecycle, budgets, enabled_tools)
    VALUES ('Eval Screens', 'Compare configs', 'shadow', ${sql.json(uncapped)}, ${sql.json([])})
    RETURNING id
  `;
  const cfg = {
    name: 'Eval Screens',
    role: 'Sales',
    personality: 'Direct',
    mission: 'Compare configs',
    instructions: 'Be concise',
    engagementCriteria: 'B2B leads',
    models: {
      defaults: {
        main: { modelId: 'fixture/main' },
        reading: { modelId: 'fixture/reading' },
      },
    },
  };
  const [v1] = await sql`
    INSERT INTO agent_configurations(agent_id, version, config, actor)
    VALUES (${agent.id}, 1, ${sql.json(cfg)}, 'admin@example.com')
    RETURNING id, version
  `;
  const [v2] = await sql`
    INSERT INTO agent_configurations(agent_id, version, config, actor)
    VALUES (${agent.id}, 2, ${sql.json({ ...cfg, personality: 'Warmer' })}, 'admin@example.com')
    RETURNING id, version
  `;
  await sql`INSERT INTO agent_credentials VALUES (${agent.id}, ${encryptCredential(agent.id, 'secret')})`;

  const [run] = await sql`
    INSERT INTO simulation_runs(agent_id, configuration_id, origin, input, status, result, actor, expires_at, finished_at)
    VALUES (
      ${agent.id},
      ${v2.id},
      'playground',
      ${'Need a CRM that keeps follow-ups personal.'},
      'completed',
      ${sql.json({
        steps: [],
        actions: [
          {
            type: 'reply',
            draft: 'Happy to help.',
            reason: 'relevant',
            policy: 'suppressed',
            effect: 'Simulation only.',
          },
        ],
        error: null,
      })},
      'admin@example.com',
      now() + interval '1 hour',
      now()
    )
    RETURNING id, input
  `;

  return { agent, v1, v2, run };
}

for (const width of [1440, 390] as const) {
  test(`evaluation workflow screenshots at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    const { agent, v1, v2, run } = await seedComparisonFixture();

    await page.goto(agentLinks.run(agent.id, run.id));
    await expect(page.getByRole('heading', { name: 'Older work', exact: true })).toBeVisible();
    await expect(page.locator(`#run-${run.id}`)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save as a test case' })).toBeVisible();
    // Ensure the button is laid out, then reset scroll so the sticky header is at the top.
    await page.getByRole('button', { name: 'Save as a test case' }).scrollIntoViewIfNeeded();
    await screenshotToArtifacts(page, `evaluation-save-case-${width}.png`);

    const saved = await saveEvaluationCase({
      actor: 'admin@example.com',
      agentId: agent.id,
      title: 'CRM lead post',
      source: { runId: run.id as string },
    });
    expect('caseId' in saved).toBe(true);
    if (!('caseId' in saved)) return;

    await page.goto('/evaluations');
    await expect(page.getByRole('heading', { name: 'Test cases' })).toBeVisible();
    const added = page.getByRole('dialog', { name: 'Add a test case' });
    await page.getByRole('button', { name: 'Add test case' }).click();
    await added.getByLabel(/^Name/).fill('Written by hand');
    await added.getByLabel('What someone writes to the agent').fill('Do you ship to Finland?');
    await added.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(added).toBeHidden();
    await expect(page.getByRole('link', { name: /^Written by hand/ })).toContainText('Never run');

    await page.getByRole('link', { name: /^CRM lead post/ }).click();
    await expect(page.getByRole('region', { name: 'What the agent is given' })).toContainText(
      'Need a CRM that keeps follow-ups personal.',
    );
    await page.getByRole('button', { name: 'Run', exact: true }).click();
    await page.getByRole('combobox', { name: 'Version', exact: true }).click();
    await page.getByRole('option', { name: 'Version 1', exact: true }).click();
    await page.getByRole('combobox', { name: 'Compared with' }).click();
    await page.getByRole('option', { name: 'Version 2', exact: true }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await screenshotToArtifacts(page, `evaluation-choose-configs-${width}.png`);

    const started = await startEvaluationComparison({
      actor: 'admin@example.com',
      agentId: agent.id,
      caseId: saved.caseId,
      leftConfigurationId: v1.id,
      rightConfigurationId: v2.id,
    });
    expect('comparisonId' in started).toBe(true);
    if (!('comparisonId' in started)) return;

    // What the worker leaves behind once both versions have answered.
    const sessions =
      await sql`SELECT id, configuration_id, kind FROM agent_sessions WHERE agent_id=${agent.id}`;
    for (const session of sessions) {
      await sql`INSERT INTO session_entries(session_id, seq, kind, message, configuration_id) VALUES
        (${session.id}, 1, 'events', ${sql.json({ role: 'user', content: run.input })}, ${session.configuration_id}),
        (${session.id}, 2, 'assistant', ${sql.json({ role: 'assistant', content: 'Happy to walk you through Orbit.' })}, ${session.configuration_id})`;
      await sql`UPDATE session_inbox SET delivered_seq=1 WHERE session_id=${session.id}`;
      await sql`UPDATE agent_sessions SET status='ended', ended_at=now(), next_seq=3, spend_micros=1200
        WHERE id=${session.id}`;
    }
    await sql`UPDATE evaluation_comparisons SET status='completed', finished_at=now()
      WHERE id=${started.comparisonId}`;

    await page.goto(`/evaluations/${started.comparisonId}`);
    await expect(page.getByRole('heading', { name: 'CRM lead post' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'What they were given' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Version 1' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Version 2' })).toBeVisible();
    await expect(page.getByText('Happy to walk you through Orbit.')).toHaveCount(2);
    for (const details of await page
      .getByRole('region', { name: /^Version/ })
      .getByText('Details', { exact: true })
      .all())
      await details.click();
    await expect(page.getByText('Cost $0.0012')).toHaveCount(2);
    await screenshotToArtifacts(page, `evaluation-side-by-side-${width}.png`);

    await page.goto(`/evaluations/${started.comparisonId}`);
    await expect(page.getByRole('heading', { name: 'CRM lead post' })).toBeVisible();
    await screenshotToArtifacts(page, `evaluation-reopen-${width}.png`);
  });
}

test('a reviewed tag keeps its version when moved before queuing an eval', async ({ page }) => {
  const { agent, v1, v2, run } = await seedComparisonFixture();
  await saveEvaluationCase({
    actor: 'admin@example.com',
    agentId: agent.id,
    title: 'Compare refs',
    source: { runId: run.id as string },
  });
  const path = `/agents/${agent.id}/versions`;
  await page.goto(path + '?right=' + v1.id);
  const nameVersion = async (version: number) => {
    await page.getByRole('button', { name: `More for version ${version}` }).click();
    await page.getByRole('menuitem', { name: 'Give it a name…' }).click();
    const panel = page.getByRole('dialog', { name: `Name version ${version}` });
    await panel.getByLabel('Name', { exact: true }).fill('baseline');
    await panel.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(panel).toBeHidden();
  };
  await nameVersion(1);
  await expect(page.getByRole('main')).toContainText('· baseline');
  await page.goto(path + '?right=' + v2.id);
  await chooseOption(page.getByRole('combobox', { name: 'Compared with' }), {
    label: 'baseline (v1)',
  });
  await expect(page).toHaveURL(/baseline/);
  await page.getByRole('button', { name: 'More for version 2' }).click();
  const evalLink = page.getByRole('menuitem', { name: 'Compare on your test cases' });
  await expect(evalLink).toHaveAttribute('href', /baseline/);
  await screenshotToArtifacts(page, 'agent-version-comparison.png');
  const reviewed = await evalLink.getAttribute('href');
  await page.keyboard.press('Escape');
  await nameVersion(2);
  await expect(page.getByRole('main')).toContainText('· baseline');
  const unavailable = new URL(reviewed!, page.url());
  unavailable.searchParams.set('left', '11111111-1111-4111-a111-111111111111');
  await page.goto(unavailable.href);
  const runPanel = page.getByRole('dialog', { name: 'Run “Compare refs”' });
  await runPanel.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(runPanel.getByRole('alert')).toContainText('A selected version is unavailable');
  expect(await sql`select id from evaluation_comparisons where agent_id=${agent.id}`).toHaveLength(
    0,
  );
  await page.goto(reviewed!);
  await expect(page.getByRole('combobox', { name: 'Version', exact: true })).toContainText(
    'baseline (v1)',
  );
  await runPanel.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page).toHaveURL(/\/evaluations\/[\da-f-]+$/);
  await expect(page.getByRole('heading', { name: 'baseline', exact: true })).toBeVisible();
  const [result] =
    await sql`select left_configuration_id, right_configuration_id from evaluation_comparisons where agent_id=${agent.id}`;
  expect(result).toMatchObject({ left_configuration_id: v1.id, right_configuration_id: v2.id });
});
