import { expect, test } from '@playwright/test';
import postgres from 'postgres';

import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { openAgentPlace, openNewAgent } from './workspace-nav';

test('an admin can index, inspect and enable an agent’s knowledge library', async ({ page }) => {
  const sql = postgres('postgres://orbit:orbit_dev@localhost:5432/orbit_test');
  try {
    await truncateWorkspaceFixtures(
      sql,
      'web_citations, web_crawls, agent_firecrawl_credentials, agent_memory_evidence_revisions, agent_memories, person_relationship_notes, person_identity_changes, person_link_rejections, person_contacts, person_identities, people, evaluation_comparisons, evaluation_cases, agent_activity_events, follow_ups, outbound_actions, source_events, email_messages, email_threads, email_mailboxes, knowledge_chunks, knowledge_documents, knowledge_library_grants, knowledge_libraries, recipient_consents, introduction_proposals, policy_decisions, action_intents, usage_counters, simulation_runs, jobs, agent_credentials, x_reply_credentials, agent_configurations, agent_skills, agent_mcp_connections, skills, mcp_connections, sessions, agents, audit, login_attempts',
    );
  } finally {
    await sql.end();
  }
  await page.goto('/login');
  await page.getByLabel(/^Email/).fill('admin@example.com');
  await page.getByLabel(/^Password/).fill('test-only-password-123456');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await openNewAgent(page);
  await page.getByLabel(/^Name/).fill('Knowledge browser test');
  await page.getByLabel('What should it do?').fill('Answer questions using the library.');
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(page).toHaveURL(/\/agents\//);

  await openAgentPlace(page, 'knowledge');
  const toggle = page.getByRole('switch', { name: 'Look things up in documents before answering' });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');

  const known = page.getByRole('region', { name: 'What it knows', exact: true });
  const add = page.getByRole('button', { name: 'Add to what Knowledge browser test knows' });
  const panel = page.getByRole('dialog');
  await add.click();
  await panel
    .getByLabel('File', { exact: true })
    .last()
    .setInputFiles({
      name: 'billing.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Billing\nThe invoice due date is December 7.'),
    });
  await panel.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(panel).toBeHidden();
  const item = known.getByRole('link', { name: /^billing/ });
  await expect(item).toContainText('Ready', { timeout: 20000 });

  // Text is kept as a document under the title it was given.
  await add.click();
  await panel.getByRole('radio', { name: 'Text', exact: true }).check();
  await panel.getByLabel('Title', { exact: true }).fill('Opening hours');
  await panel
    .getByRole('textbox', { name: 'Text', exact: true })
    .fill('We open at nine on weekdays.');
  await panel.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(panel).toBeHidden();
  await expect(known.getByRole('link', { name: /^Opening hours/ })).toContainText('Ready', {
    timeout: 20000,
  });

  await page.getByRole('searchbox', { name: 'Question' }).fill('invoice due date');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const check = page.getByRole('region', { name: 'See what Knowledge browser test would find' });
  await expect(check.getByText(/December 7/).first()).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await openAgentPlace(page, 'try it out');
  await openAgentPlace(page, 'knowledge');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await item.click();
  await expect(page.getByText('The invoice due date is December 7.')).toBeVisible();
  await page.getByRole('button', { name: 'Actions for billing' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page).toHaveURL(/\/brief/);
  await expect(known).toBeVisible();
  await expect(item).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Question' }).fill('invoice due date');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(check.getByRole('status')).toBeVisible();
  await expect(check.getByText(/December 7/)).toHaveCount(0);
});
