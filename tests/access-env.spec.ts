import { expect, test } from '@playwright/test';
import postgres from 'postgres';

import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { capturePage } from './screenshot';
import { openAccessSection, openWorkspaceTab } from './workspace-nav';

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
  await page.getByLabel('Template', { exact: true }).click();
  await page.getByRole('option', { name: 'Blank', exact: true }).click();
  await page.getByLabel(/^Name/).fill('Env Default Agent');
  await page.getByLabel(/^Mission/).fill('Use the server OpenRouter key by default.');
  await page.getByRole('button', { name: 'Create shadow agent' }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page).toHaveURL(/\/agents\//);
  await page.getByRole('link', { name: 'Skip onboarding' }).click();
  await expect(page).not.toHaveURL(/onboarding=/);
  await openWorkspaceTab(page, 'Access');
  await openWorkspaceTab(page, 'Routines');
  const following = page.getByRole('region', { name: 'X following', exact: true });
  await following.locator('summary').click();
  await following.getByLabel('Following strategy').fill('Follow authors of primary research.');
  await following.getByLabel('Enable routine').check();
  await following.getByRole('button', { name: 'Save X following routine' }).click();
  await expect(page.getByText('Routine saved.', { exact: true })).toBeVisible();
  await page.reload();
  await following.locator('summary').click();
  await expect(following.getByLabel('Enable routine')).toBeChecked();
  await expect(following.getByLabel('Following strategy')).toHaveValue(
    'Follow authors of primary research.',
  );
  await following.scrollIntoViewIfNeeded();
  await capturePage(page, 'test-results/x-following-routine.png');
  await openWorkspaceTab(page, 'Following');
  await expect(page.getByRole('link', { name: 'Following settings' })).toBeVisible();
  await capturePage(page, 'test-results/x-following-list.png');
  await page.getByRole('link', { name: 'Following settings' }).click();
  await expect(following.getByLabel('Following strategy')).toBeFocused();
  await openWorkspaceTab(page, 'Access');
  await openAccessSection(page, 'Social feeds');
  await expect(page.getByText('No X account connected.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Enable feed access' }).click();
  await expect(page.getByText('Feed access · Enabled')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Feed access · Enabled')).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await capturePage(page, `test-results/access-social-feeds-${width}.png`);
  }
  await page.getByRole('button', { name: 'Disable feed access' }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByText('Feed access · Disabled')).toBeVisible();
  await page.getByRole('link', { name: 'Manage X account' }).click();
  await expect(page.locator('#x-account')).toBeVisible();
  await openAccessSection(page, 'OpenRouter');

  await expect(
    page.getByRole('heading', { name: 'Using environment default', exact: true }),
  ).toBeVisible();
  await expect(
    page.locator('#credential').getByText('Environment default', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('#credential')).not.toContainText('test-only-env-default');
  await expect(page.getByText('OpenRouter environment default', { exact: true })).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await capturePage(page, `test-results/access-environment-Light-${width}.png`);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByLabel('Agent API key', { exact: true }).fill('test-only-agent-override');
  await page.getByRole('button', { name: 'Save agent key', exact: true }).click();
  await expect(page.getByText('Credential saved encrypted.', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: "Using this agent's key", exact: true }),
  ).toBeVisible();
  await expect(page.locator('#credential')).not.toContainText('test-only-agent-override');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await capturePage(page, `test-results/access-agent-override-Light-${width}.png`);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Remove agent key', exact: true }).click();
  await expect(
    page.getByText('Credential removed. Simulations will use the environment default.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Using environment default', exact: true }),
  ).toBeVisible();
});
