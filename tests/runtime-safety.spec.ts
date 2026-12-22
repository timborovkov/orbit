import { expect, type Page, test } from '@playwright/test';
import postgres from 'postgres';

import { completeTry } from './completed-try';
import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { capturePage } from './screenshot';
import { openAccessSection, openWorkspaceTab } from './workspace-nav';

const sql = postgres('postgres://orbit:orbit_dev@localhost:5432/orbit_test');
const email = 'admin@example.com';
const password = 'test-only-password-123456';

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Password/).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
}

async function createAgent(page: Page, name: string) {
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await page.getByLabel(/^Name/).fill(name);
  await page.getByLabel(/^Mission/).fill('Operate within budgets and lifecycle controls.');
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await page.waitForURL(/\/agents\//);
  await page.goto('/');
}

test.beforeEach(async () => {
  await truncateWorkspaceFixtures(
    sql,
    'web_citations, web_crawls, agent_firecrawl_credentials, agent_memory_evidence_revisions, agent_memories, person_relationship_notes, person_identity_changes, person_link_rejections, person_contacts, person_identities, people, evaluation_comparisons, evaluation_cases, agent_activity_events, follow_ups, outbound_actions, source_events, discovery_cursors, email_messages, email_threads, email_mailboxes, knowledge_chunks, knowledge_documents, knowledge_library_grants, knowledge_libraries, recipient_consents, introduction_proposals, policy_decisions, action_intents, usage_counters, simulation_runs, jobs, agent_credentials, x_reply_credentials, agent_configurations, agent_skills, agent_mcp_connections, skills, mcp_connections, sessions, agents, audit, login_attempts',
  );
  await sql`UPDATE controls SET paused=true`;
});

test.afterAll(async () => {
  await sql.end();
});

test('lifecycle controls, budgets and run states on desktop and mobile', async ({ page }) => {
  test.setTimeout(120000);
  await signIn(page);
  await createAgent(page, 'Runtime');
  await page.getByRole('link', { name: 'Runtime' }).click();
  await expect(page.getByRole('heading', { name: 'Runtime', exact: true })).toBeVisible();
  await expect(page.getByText('Practice', { exact: true }).first()).toBeVisible();

  await openWorkspaceTab(page, 'Settings');
  await openAccessSection(page, 'On, off and practice');
  await expect(
    page.getByRole('heading', { name: 'On, off and practice', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('It can send through the channels you allowed', { exact: false }),
  ).toBeVisible();
  const lifecycle = page.getByRole('list', { name: 'Modes' });
  const pause = lifecycle.getByRole('button', { name: 'Pause', exact: true });
  await pause.focus();
  await expect(pause).toBeFocused();
  await page.keyboard.press('Enter');
  // Lifecycle form unmounts on success (Current replaces the button), so assert durable UI.
  await expect(page.locator('.agent-name-line')).toContainText('Paused');
  await expect(page.locator('#lifecycle .lifecycle-card.is-selected h3')).toHaveText('Paused');

  const agentId = new URL(page.url()).pathname.split('/')[2]!;
  await page.getByRole('button', { name: 'Go live', exact: true }).click();
  await expect(
    page
      .getByRole('list', { name: 'Modes' })
      .getByText('This version has not been checked yet', { exact: false }),
  ).toBeVisible();
  const checked = await completeTry(sql, agentId);
  await page.getByRole('button', { name: 'Go live', exact: true }).click();
  await expect(page.locator('.agent-name-line')).toContainText('Live');
  await expect(page.locator('#lifecycle .lifecycle-card.is-selected h3')).toHaveText('Live');
  await expect(
    page.getByText('It can send through the channels you allowed', { exact: false }),
  ).toBeVisible();

  await sql`DELETE FROM agent_sessions WHERE id=${checked}`;

  await openAccessSection(page, 'Spending limits');
  await expect(page.getByRole('heading', { name: 'Spending limits', exact: true })).toBeVisible();
  await page.getByText('More limits', { exact: false }).click();
  await page.getByLabel('Steps, at most', { exact: true }).fill('8');
  await page.getByRole('button', { name: 'Save limits', exact: true }).click();
  await expect(page.getByText('Limits saved.', { exact: false })).toBeVisible();

  await openWorkspaceTab(page, 'Try it out');
  await expect(page.getByLabel(/^Message or post/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Submit', exact: true })).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 900 });
  await openWorkspaceTab(page, 'Settings');
  await capturePage(page, 'test-results/runtime-access-desktop.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await capturePage(page, 'test-results/runtime-access-mobile.png');

  await openWorkspaceTab(page, 'History');
  await expect(page.getByRole('heading', { name: 'History', level: 2, exact: true })).toBeVisible();
  await expect(page.getByText('No earlier work.', { exact: false })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await capturePage(page, 'test-results/runtime-history-desktop.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await capturePage(page, 'test-results/runtime-history-mobile.png');
});

test('administrators control independent spend caps, consent and proposal review', async ({
  page,
}) => {
  await signIn(page);
  await createAgent(page, 'Review Agent');
  await page.getByRole('link', { name: 'Review Agent' }).click();
  await openWorkspaceTab(page, 'Settings');
  await openAccessSection(page, 'Spending limits');
  const dailyCap = page.getByRole('switch', { name: /No limit for daily/ });
  await dailyCap.click();
  await expect(dailyCap).toHaveAttribute('aria-checked', 'true');
  await page.getByLabel('Per month', { exact: true }).fill('4.50');
  await page.getByRole('button', { name: 'Save limits', exact: true }).click();
  await expect(page.getByText('Limits saved.')).toBeVisible();
  await expect(dailyCap).toBeChecked();
  await expect(page.getByLabel('Per day', { exact: true })).toBeDisabled();
  await expect(page.locator('#budgets').getByText('All changes saved')).toBeVisible();
  const [agent] = await sql`SELECT id, budgets FROM agents WHERE name='Review Agent'`;
  expect(agent.budgets).toMatchObject({ dailySpendCents: null, monthlySpendCents: 450 });

  await openAccessSection(page, 'People and introductions');
  const introductionConsent = page.getByRole('checkbox', { name: 'Introductions', exact: true });
  await expect(introductionConsent).toBeChecked();
  await introductionConsent.uncheck();
  await page.getByRole('button', { name: 'Save consent requirements', exact: true }).click();
  await expect(page.getByText('Consent requirements saved.')).toBeVisible();
  await expect(introductionConsent).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Escalations', exact: true })).toBeChecked();
  const [consentPolicy] = await sql`SELECT consent_required_tools FROM agents WHERE id=${agent.id}`;
  expect(consentPolicy.consent_required_tools).toEqual(['escalate']);
  await page.getByLabel('Person', { exact: false }).filter({ visible: true }).fill('fixture-a');
  await page
    .getByLabel('Where they said it', { exact: false })
    .fill('Synthetic conversation record');
  await page.getByRole('button', { name: 'Save answer', exact: true }).click();
  await expect(page.getByText('Consent recorded.')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Recent consent records' })).toContainText('· Yes');
  await page.getByLabel('Their answer').click();
  await page.getByRole('option', { name: 'No', exact: true }).click();
  await page.getByRole('button', { name: 'Save answer', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Recent consent records' })).toContainText('· No');

  await openAccessSection(page, 'Ask me first');
  const replyApproval = page.getByRole('switch', { name: 'Answer someone', exact: true });
  await replyApproval.click();
  await expect(replyApproval).toHaveAttribute('aria-checked', 'true');
  const introduceApproval = page.getByRole('switch', { name: 'Introduce two people', exact: true });
  await expect(introduceApproval).toHaveAttribute('aria-checked', 'false');
  await introduceApproval.click();
  await expect(
    page.getByRole('switch', { name: 'Hand over to a person', exact: true }),
  ).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('button', { name: 'Save rules', exact: true }).click();
  await expect(page.getByText('Approval requirements saved.')).toBeVisible();
  await expect(replyApproval).toBeChecked();
  await expect(introduceApproval).toBeChecked();
  const [approvalPolicy] = await sql`SELECT approval_tools FROM agents WHERE id=${agent.id}`;
  // What a new agent sends under its own name asks first from the start.
  expect(approvalPolicy.approval_tools.toSorted()).toEqual([
    'email.send',
    'introduce',
    'reply',
    'x.post',
    'x_dm.reply',
  ]);
  await sql`UPDATE controls SET paused=false`;
  await sql`
    INSERT INTO action_intents(agent_id, action_type, payload, idempotency_key, decision, review_status)
    VALUES
      (${agent.id}, 'reply', '{"draft": "First fixture"}', 'accept-fixture', 'needs-approval', 'pending'),
      (${agent.id}, 'reply', '{"draft": "Second fixture"}', 'reject-fixture', 'needs-approval', 'pending')
  `;

  await page.reload();
  await openWorkspaceTab(page, /Approvals/);
  const proposals = page.getByRole('list', { name: 'Requests, waiting ones first' });
  const toApprove = proposals.getByRole('listitem').filter({ hasText: 'First fixture' });
  await toApprove.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(toApprove.getByText('Approved', { exact: true })).toBeVisible();
  const toReject = proposals.getByRole('listitem').filter({ hasText: 'Second fixture' });
  await toReject.getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(toReject.getByText('Rejected', { exact: true })).toBeVisible();
});
