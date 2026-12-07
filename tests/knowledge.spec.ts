import { expect, test } from '@playwright/test';
import postgres from 'postgres';

import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { openWorkspaceTab } from './workspace-nav';

test('an admin can index, inspect and enable an agent’s knowledge library', async ({ page }) => {
  const sql = postgres('postgres://orbit:orbit_dev@localhost:5432/orbit_test');
  try {
    await truncateWorkspaceFixtures(
      sql,
      'web_citations, web_crawls, agent_firecrawl_credentials, agent_memory_evidence_revisions, agent_memories, person_relationship_notes, person_identity_changes, person_link_rejections, person_contacts, person_identities, people, evaluation_comparisons, evaluation_cases, agent_activity_events, follow_ups, outbound_actions, source_events, discovery_cursors, email_messages, email_threads, email_mailboxes, knowledge_chunks, knowledge_documents, knowledge_library_grants, knowledge_libraries, recipient_consents, introduction_proposals, policy_decisions, action_intents, usage_counters, simulation_runs, jobs, agent_credentials, x_reply_credentials, agent_configurations, agent_skills, agent_mcp_connections, skills, mcp_connections, sessions, agents, audit, login_attempts',
    );
  } finally {
    await sql.end();
  }
  await page.goto('/login');
  await page.getByLabel(/^Email/).fill('admin@example.com');
  await page.getByLabel(/^Password/).fill('test-only-password-123456');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await page.getByLabel(/^Name/).fill('Knowledge browser test');
  await page.getByLabel(/^Mission/).fill('Answer questions using the library.');
  await page.getByRole('button', { name: 'Create shadow agent' }).click();
  await expect(page).toHaveURL(/\/agents\//);
  await page.getByRole('link', { name: 'Skip onboarding' }).click();
  await expect(page).not.toHaveURL(/onboarding=/);

  await openWorkspaceTab(page, 'Knowledge');
  const section = page.getByLabel('Knowledge section', { exact: true });
  if (await section.count()) {
    await section.click();
    await page.getByRole('option', { name: 'Playground' }).click();
  } else {
    await page.getByRole('button', { name: 'Playground', exact: true }).click();
  }
  const toggle = page.getByRole('switch', { name: 'Use knowledge in Playground' });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');

  if (await section.count()) {
    await section.click();
    await page.getByRole('option', { name: 'Documents' }).click();
  } else {
    await page.getByRole('button', { name: 'Documents', exact: true }).click();
  }
  const library = page.getByRole('region', { name: 'Documents' });
  const file = {
    name: 'billing.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Billing\nThe invoice due date is December 7.'),
  };
  await library.locator('input[type=file]').first().setInputFiles(file);
  const item = library.getByRole('listitem').filter({ hasText: 'billing' });
  await expect(item.getByText('Ready', { exact: true })).toBeVisible({ timeout: 20000 });

  if (await section.count()) {
    await section.click();
    await page.getByRole('option', { name: 'Inspector' }).click();
  } else {
    await page.getByRole('button', { name: 'Inspector', exact: true }).click();
  }
  await page.getByRole('textbox', { name: 'Query' }).fill('invoice due date');
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  const inspector = page.getByRole('region', { name: 'Inspector' });
  await expect(inspector.getByText(/December 7/).first()).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await openWorkspaceTab(page, 'Playground');
  await openWorkspaceTab(page, 'Knowledge');
  const mobileSection = page.getByLabel('Knowledge section', { exact: true });
  await mobileSection.click();
  await page.getByRole('option', { name: 'Playground' }).click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await mobileSection.click();
  await page.getByRole('option', { name: 'Documents' }).click();
  await item.getByRole('button', { name: 'Actions for billing' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(item).toHaveCount(0);
  await mobileSection.click();
  await page.getByRole('option', { name: 'Inspector' }).click();
  await expect(inspector.getByText(/December 7/)).toHaveCount(0);
});
