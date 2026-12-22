import { expect, test } from '@playwright/test';
import postgres from 'postgres';

import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { capturePage } from './screenshot';
import {
  chooseActivity,
  openAccessSection,
  openActivity,
  openChannel,
  openWorkspaceTab,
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
    'web_citations, web_crawls, agent_firecrawl_credentials, agent_memory_evidence_revisions, agent_memories, person_relationship_notes, person_identity_changes, person_link_rejections, person_contacts, person_identities, people, evaluation_comparisons, evaluation_cases, agent_activity_events, follow_ups, outbound_actions, source_events, discovery_cursors, email_messages, email_threads, email_mailboxes, knowledge_chunks, knowledge_documents, knowledge_library_grants, knowledge_libraries, recipient_consents, introduction_proposals, policy_decisions, action_intents, usage_counters, simulation_runs, jobs, agent_credentials, x_reply_credentials, agent_configurations, agent_skills, agent_mcp_connections, skills, mcp_connections, sessions, agents, audit, login_attempts',
  );
  await page.goto('/login');
  await page.getByLabel(/^Email/).fill('admin@example.com');
  await page.getByLabel(/^Password/).fill('test-only-password-123456');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await page.getByRole('radio', { name: 'Something else', exact: true }).check();
  await page.getByLabel(/^Name/).fill('Env Default Agent');
  await page.getByLabel(/^Mission/).fill('Use the server OpenRouter key by default.');
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page).toHaveURL(/\/agents\//);
  await openChannel(page, 'X');
  const following = await openActivity(page, 'Follow the right people');
  await chooseActivity(following, 'Ask me first');
  await following.getByLabel('Who to follow').fill('Follow authors of primary research.');
  await following.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Changes saved.', { exact: true })).toBeVisible();
  await page.reload();
  await openActivity(page, 'Follow the right people');
  await expect(following.getByRole('radio', { name: /^Ask me first/ })).toBeChecked();
  await expect(following.getByLabel('Who to follow')).toHaveValue(
    'Follow authors of primary research.',
  );
  await following.scrollIntoViewIfNeeded();
  await capturePage(page, 'test-results/x-following-routine.png');
  await openWorkspaceTab(page, 'Following');
  await expect(page.getByRole('link', { name: 'Following settings' })).toBeVisible();
  await capturePage(page, 'test-results/x-following-list.png');
  await page.getByRole('link', { name: 'Following settings' }).click();
  await expect(following.getByLabel('Who to follow')).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Connect an X account' })).toBeVisible();
  const feed = page.getByRole('switch', { name: 'Read its home timeline' });
  await feed.click();
  await expect(feed).toBeChecked();
  await expect(page.getByText('Needs an X account.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(feed).toBeChecked();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await capturePage(page, `test-results/access-social-feeds-${width}.png`);
  }
  await feed.click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(feed).not.toBeChecked();
  // Links from before the settings moved still open the right place.
  await page.goto(`${new URL(page.url()).pathname}?tab=access&access=feeds`);
  await expect(page.locator('#x-account')).toBeVisible();
  await openWorkspaceTab(page, 'Settings');
  await openAccessSection(page, 'AI model');

  await expect(
    page.getByRole('heading', { name: 'Connected with the shared key', exact: true }),
  ).toBeVisible();
  await expect(page.locator('#credential')).not.toContainText('test-only-env-default');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await capturePage(page, `test-results/access-environment-Light-${width}.png`);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByLabel('OpenRouter API key', { exact: true }).fill('test-only-agent-override');
  await page.getByRole('button', { name: 'Save key', exact: true }).click();
  await expect(page.getByText('Key saved.', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Connected with its own key', exact: true }),
  ).toBeVisible();
  await expect(page.locator('#credential')).not.toContainText('test-only-agent-override');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await capturePage(page, `test-results/access-agent-override-Light-${width}.png`);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Remove key', exact: true }).click();
  await expect(
    page.getByText('Key removed. The agent now uses the shared one.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Connected with the shared key', exact: true }),
  ).toBeVisible();
});
