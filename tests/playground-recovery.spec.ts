import { execFile } from 'node:child_process';

import { expect, test } from '@playwright/test';
import postgres from 'postgres';

import { orbitTestWebServer } from '../playwright.config';
import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { openAgentPlace, openNewAgent } from './workspace-nav';

const sql = postgres(orbitTestWebServer.env.DATABASE_URL);

test.afterAll(async () => {
  await sql.end();
});

test('Try it out keeps a try over a reload and shows what the agent did', async ({ page }) => {
  await truncateWorkspaceFixtures(
    sql,
    'web_citations, web_crawls, agent_firecrawl_credentials, agent_memory_evidence_revisions, agent_memories, person_relationship_notes, person_identity_changes, person_link_rejections, person_contacts, person_identities, people, evaluation_comparisons, evaluation_cases, agent_activity_events, follow_ups, outbound_actions, source_events, email_messages, email_threads, email_mailboxes, knowledge_chunks, knowledge_documents, knowledge_library_grants, knowledge_libraries, recipient_consents, introduction_proposals, policy_decisions, action_intents, usage_counters, simulation_runs, jobs, agent_credentials, x_reply_credentials, agent_configurations, agent_skills, agent_mcp_connections, skills, mcp_connections, sessions, agents, audit, login_attempts',
  );
  await sql`UPDATE controls SET paused=false`;

  await page.goto('/login');
  await page.getByLabel(/^Email/).fill(orbitTestWebServer.env.ORBIT_ADMIN_EMAIL);
  await page.getByLabel(/^Password/).fill(orbitTestWebServer.env.ORBIT_ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await openNewAgent(page);
  await page.getByLabel(/^Name/).fill('Recovery fixture');
  await page.getByLabel('What should it do?').fill('Answer support questions.');
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(page).toHaveURL(/\/agents\//);
  await openAgentPlace(page, 'try it out');

  const [configuration] = await sql<{ id: string; agentId: string }[]>`
    SELECT id, agent_id AS "agentId" FROM agent_configurations
  `;
  const route = `/api/agents/${configuration.agentId}/chat`;
  const input = 'How do I reset my password?';
  const invalid = await page.request.post(route, {
    headers: { origin: 'http://localhost:3000' },
    data: { text: input, from: 'orbit', configurationId: configuration.id },
  });
  expect(invalid.status()).toBe(400);

  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await page.getByLabel('Their name or handle').fill('sam@example.com');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByText('From sam@example.com')).toBeVisible();
  await page.getByLabel('Message or post', { exact: true }).fill(input);
  const request = page.waitForRequest(
    (candidate) => candidate.method() === 'POST' && new URL(candidate.url()).pathname === route,
  );
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  expect((await request).postDataJSON()).toMatchObject({
    from: 'external',
    text: `From sam@example.com:\n${input}`,
    configurationId: configuration.id,
  });
  await expect(page.getByText('Starting…')).toBeVisible();

  // Nothing depends on this page staying open.
  await page.reload();
  await page.getByRole('button', { name: 'Earlier tries' }).click();
  await page.getByRole('button', { name: new RegExp(input.replace('?', '\\?')) }).click();
  const transcript = page.getByRole('log');
  await expect(transcript).toContainText(input);
  await expect(page.getByText('Starting…')).toBeVisible();

  const worker = execFile(
    'bun',
    [
      '--no-env-file',
      require.resolve('./fixtures/session-worker.ts'),
      configuration.agentId,
      JSON.stringify([
        { calls: [['update_plan', { plan: 'Explain the reset link.' }]] },
        { text: 'Here is <b>your</b> deterministic support reply.' },
      ]),
    ],
    {
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: orbitTestWebServer.env.DATABASE_URL,
        ORBIT_ENCRYPTION_KEY: orbitTestWebServer.env.ORBIT_ENCRYPTION_KEY,
        OPENROUTER_API_KEY: 'test-only-fixture',
      },
      timeout: 20000,
    },
  );
  worker.stdin?.end();
  await expect(
    transcript.getByText('Here is <b>your</b> deterministic support reply.', { exact: true }),
  ).toBeVisible();
  await expect(transcript.getByRole('list', { name: 'What it did' })).toContainText('Update plan');
  const more = page.getByRole('button', { name: 'More about this try' });
  await more.click();
  await page.getByRole('menuitem', { name: 'Plan and notes' }).click();
  await expect(page.getByRole('region', { name: 'Plan' })).toContainText('Explain the reset link.');
  await page.keyboard.press('Escape');
  await more.click();
  await page.getByRole('menuitem', { name: 'Save as test case' }).click();
  const saved = page.getByRole('dialog', { name: 'Save as a test case' });
  await saved.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(saved).toBeHidden();
  await expect(page.getByText('Saved. You find it in Settings, Test cases.')).toBeVisible();

  await page.getByRole('button', { name: 'Start over', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'What might someone ask Recovery fixture?' }),
  ).toBeVisible();
});
