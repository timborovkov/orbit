import { execFile } from 'node:child_process';

import { expect, type Page, test } from '@playwright/test';
import postgres from 'postgres';

import { orbitTestWebServer } from '../playwright.config';
import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { openAgentPlace, openNewAgent } from './workspace-nav';

const sql = postgres(orbitTestWebServer.env.DATABASE_URL);

test.afterAll(async () => {
  await sql.end();
});

/** The next message reaches Orbit, but the page never hears so. */
async function loseNextAnswer(page: Page, path: string, whileSending?: () => Promise<void>) {
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      await route.fetch();
      await whileSending?.();
      await route.abort();
    },
    { times: 1 },
  );
}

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
  // An example chosen now would make the text that comes back count as another message.
  await loseNextAnswer(page, route, () =>
    expect(page.locator('.try-examples button').first()).toBeDisabled(),
  );
  const submit = page.getByRole('button', { name: 'Submit', exact: true });
  await submit.click();
  expect((await request).postDataJSON()).toMatchObject({
    from: 'external',
    text: `From sam@example.com:\n${input}`,
    configurationId: configuration.id,
  });
  // Sending it again leads to the try that the first sending started.
  await expect(page.locator('.form-error')).toBeVisible();
  await submit.click();
  await expect(page.getByText('Starting…')).toBeVisible();
  expect(await sql`SELECT id FROM agent_sessions WHERE kind='playground'`).toHaveLength(1);

  // Nothing depends on this page staying open.
  await page.reload();
  await page.getByRole('button', { name: 'Earlier tries' }).click();
  await page.getByRole('button', { name: new RegExp(input.replace('?', '\\?')) }).click();
  const transcript = page.getByRole('log');
  await expect(transcript).toContainText(input);
  await expect(page.getByText('Starting…')).toBeVisible();
  const setup = page.getByText(/^Setup: \d of 5 done$/);
  const doneBefore = Number(/\d/.exec(await setup.innerText())![0]);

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
  // The finished try counts as a setup step without a reload.
  await expect(setup).toHaveText(`Setup: ${doneBefore + 1} of 5 done`);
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

  // A message corrected after an unclear sending is another message.
  await loseNextAnswer(page, route);
  await page.getByLabel('Message or post', { exact: true }).fill('And my usrname?');
  await submit.click();
  await expect(page.locator('.form-error')).toBeVisible();
  await page.getByLabel('Message or post', { exact: true }).fill('And my username?');
  await submit.click();
  await expect(page.getByLabel('Message or post', { exact: true })).toHaveValue('');
  expect(await sql`SELECT id FROM session_inbox WHERE body LIKE '%And my username?'`).toHaveLength(
    1,
  );

  await page.getByRole('button', { name: 'Start over', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'What might someone ask Recovery fixture?' }),
  ).toBeVisible();

  await page.goto(`/agents/${configuration.agentId}/chat`, { waitUntil: 'networkidle' });
  const message = page.getByLabel('Your message', { exact: true });
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  await loseNextAnswer(page, `/api/agents/${configuration.agentId}/admin-chat`);
  await message.fill('Write to Sma');
  await send.click();
  await expect(page.locator('.form-error')).toBeVisible();
  await message.fill('Write to Sam');
  await send.click();
  await expect(message).toHaveValue('');
  expect(await sql`SELECT id FROM session_inbox WHERE body='Write to Sam'`).toHaveLength(1);
});
