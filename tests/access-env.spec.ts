import { expect, test } from '@playwright/test';
import postgres from 'postgres';

import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { capturePage } from './screenshot';
import {
  chooseMode,
  closePanel,
  openAgentPlace,
  openNewAgent,
  openPanel,
  openRoutine,
  openSetting,
  saveSetting,
} from './workspace-nav';

const sql = postgres('postgres://orbit:orbit_dev@localhost:5432/orbit_test');
test.afterAll(async () => {
  await sql.end();
});

test('Access tab shows environment default and agent override without revealing key values', async ({
  page,
}) => {
  test.setTimeout(90000);
  await truncateWorkspaceFixtures(
    sql,
    'web_citations, web_crawls, agent_firecrawl_credentials, agent_memory_evidence_revisions, agent_memories, person_relationship_notes, person_identity_changes, person_link_rejections, person_contacts, person_identities, people, evaluation_comparisons, evaluation_cases, agent_activity_events, follow_ups, outbound_actions, source_events, email_messages, email_threads, email_mailboxes, knowledge_chunks, knowledge_documents, knowledge_library_grants, knowledge_libraries, recipient_consents, introduction_proposals, policy_decisions, action_intents, usage_counters, simulation_runs, jobs, agent_credentials, x_reply_credentials, agent_configurations, agent_skills, agent_mcp_connections, skills, mcp_connections, sessions, agents, audit, login_attempts',
  );
  await page.goto('/login');
  await page.getByLabel(/^Email/).fill('admin@example.com');
  await page.getByLabel(/^Password/).fill('test-only-password-123456');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await openNewAgent(page);
  await page.getByRole('radio', { name: 'None', exact: true }).check();
  await page.getByLabel(/^Name/).fill('Env Default Agent');
  await page.getByLabel('What should it do?').fill('Use the server OpenRouter key by default.');
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page).toHaveURL(/\/agents\//);
  const following = await openRoutine(page, 'Follow the right people');
  await chooseMode(following, 'Ask me first');
  await openPanel(following);
  // It is on, so what it still needs comes first.
  await expect(following.getByText('Needs an X account.')).toBeVisible();
  const strategy = await openSetting(following, 'Who to follow');
  await strategy.getByRole('textbox').fill('Follow authors of primary research.');
  await saveSetting(strategy);
  await page.reload();
  await expect(following.getByText('Follow authors of primary research.')).toBeVisible();
  await capturePage(page, 'test-results/x-following-routine.png');
  await closePanel(page);
  await expect(following.getByRole('radio', { name: 'Ask me first' })).toBeChecked();
  await openAgentPlace(page, 'following');
  const change = page.getByRole('main').getByRole('link', { name: 'Change this', exact: true });
  await expect(change).toBeVisible();
  await capturePage(page, 'test-results/x-following-list.png');
  await change.click();
  await expect(following.getByText('Follow authors of primary research.')).toBeVisible();
  await following.getByRole('link', { name: 'Fix it' }).click();
  await expect(page.getByRole('heading', { name: 'Connect an X account' })).toBeVisible();
  await openRoutine(page, 'Read the home timeline');
  const feed = page.getByRole('switch', { name: 'Read the home timeline' });
  await feed.click();
  await expect(feed).toBeChecked();
  // It shows the choice at once and is locked until that is saved.
  await expect(feed).toBeEnabled();
  await expect(page.getByText('Needs an X account', { exact: true }).last()).toBeVisible();
  await page.reload();
  await expect(feed).toBeChecked();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await capturePage(page, `test-results/access-social-feeds-${width}.png`);
  }
  await feed.click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(feed).not.toBeChecked();
  await openAgentPlace(page, 'settings');

  const settings = page.getByRole('main');
  const row = page.getByRole('button', { name: /^AI model and key/ });
  await expect(row).toContainText('with the shared key');
  await expect(settings).not.toContainText('test-only-env-default');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await capturePage(page, `test-results/access-environment-Light-${width}.png`);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  const access = await openSetting(settings, 'AI model and key');
  await expect(access).not.toContainText('test-only-env-default');
  await expect(access.getByRole('button', { name: 'Remove its key' })).toHaveCount(0);
  await access.getByLabel('OpenRouter key', { exact: true }).fill('test-only-agent-override');
  await saveSetting(access);
  await expect(page.getByText('Key saved.', { exact: true })).toBeVisible();
  await expect(row).toContainText('with its own key');
  expect(await page.content()).not.toContain('test-only-agent-override');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await capturePage(page, `test-results/access-agent-override-Light-${width}.png`);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await openSetting(settings, 'AI model and key');
  await access.getByRole('button', { name: 'Remove its key', exact: true }).click();
  await page.getByRole('button', { name: 'Remove key', exact: true }).click();
  await expect(page.getByText('Key removed', { exact: true })).toBeVisible();
  await access.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(row).toContainText('with the shared key');
});
