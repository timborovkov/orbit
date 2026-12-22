import { expect, type Page, test } from '@playwright/test';
import postgres from 'postgres';

import { completeTry } from './completed-try';
import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { capturePage } from './screenshot';
import {
  chooseMode,
  openAgentPlace,
  openNewAgent,
  openRoutine,
  saveSetting,
} from './workspace-nav';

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
  await openNewAgent(page);
  await page.getByLabel(/^Name/).fill(name);
  await page
    .getByLabel('What should it do?')
    .fill('Operate within budgets and lifecycle controls.');
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await page.waitForURL(/\/agents\//);
  await page.goto('/');
}

test.beforeEach(async () => {
  await truncateWorkspaceFixtures(
    sql,
    'web_citations, web_crawls, agent_firecrawl_credentials, agent_memory_evidence_revisions, agent_memories, person_relationship_notes, person_identity_changes, person_link_rejections, person_contacts, person_identities, people, evaluation_comparisons, evaluation_cases, agent_activity_events, follow_ups, outbound_actions, source_events, email_messages, email_threads, email_mailboxes, knowledge_chunks, knowledge_documents, knowledge_library_grants, knowledge_libraries, recipient_consents, introduction_proposals, policy_decisions, action_intents, usage_counters, simulation_runs, jobs, agent_credentials, x_reply_credentials, agent_configurations, agent_skills, agent_mcp_connections, skills, mcp_connections, sessions, agents, audit, login_attempts',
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
  await page.getByRole('link', { name: 'Runtime', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Runtime', exact: true })).toBeVisible();
  await expect(page.getByText('Practice', { exact: true }).first()).toBeVisible();

  const status = page.getByRole('button', { name: /^Status:/ });
  await status.focus();
  await page.keyboard.press('Enter');
  const live = page.getByRole('menuitemradio', { name: /^Live/ });
  await expect(live).toContainText('It can send through the channels you allowed');
  await page.getByRole('menuitemradio', { name: /^Paused/ }).press('Enter');
  await expect(status).toHaveAccessibleName(/Paused/);

  const agentId = new URL(page.url()).pathname.split('/')[2]!;
  await status.click();
  await live.click();
  const confirm = page.getByRole('alertdialog');
  await confirm.getByRole('button', { name: 'Go live', exact: true }).click();
  await expect(confirm.getByRole('alert')).toContainText('This version has not been checked yet');
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(status).toHaveAccessibleName(/Paused/);
  const checked = await completeTry(sql, agentId);
  await status.click();
  await live.click();
  await confirm.getByRole('button', { name: 'Go live', exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(status).toHaveAccessibleName(/Live/);
  await page.reload();
  await expect(status).toHaveAccessibleName(/Live/);

  await sql`DELETE FROM agent_sessions WHERE id=${checked}`;

  await openAgentPlace(page, 'spending');
  await expect(page.getByRole('heading', { name: 'Spending limits', exact: true })).toBeVisible();
  await page.getByText('More limits', { exact: false }).click();
  await page.getByLabel('Sent per day', { exact: true }).fill('8');
  await page.getByRole('button', { name: 'Save limits', exact: true }).click();
  await expect(page.getByText('Limits saved.', { exact: false })).toBeVisible();

  await openAgentPlace(page, 'try it out');
  await expect(page.getByLabel(/^Message or post/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Submit', exact: true })).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 900 });
  await openAgentPlace(page, 'settings');
  await capturePage(page, 'test-results/runtime-access-desktop.png');
  await page.setViewportSize({ width: 390, height: 844 });
  await capturePage(page, 'test-results/runtime-access-mobile.png');

  await openAgentPlace(page, 'history');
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
  await page.getByRole('link', { name: 'Review Agent', exact: true }).click();
  await openAgentPlace(page, 'spending');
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

  await openAgentPlace(page, 'people');
  await page.getByRole('button', { name: 'Set up People' }).click();
  const consentRow = page.getByRole('button', { name: /^Get their consent first/ });
  await expect(consentRow).toContainText('For introductions and escalations');
  await consentRow.click();
  const requirements = page.getByRole('dialog', { name: 'Get their consent first' });
  await requirements.getByRole('checkbox', { name: 'Introductions', exact: true }).uncheck();
  await saveSetting(requirements);
  await expect(consentRow).toContainText('For escalations');
  const [consentPolicy] = await sql`SELECT consent_required_tools FROM agents WHERE id=${agent.id}`;
  expect(consentPolicy.consent_required_tools).toEqual(['escalate']);
  const answersRow = page.getByRole('button', { name: /^Who said yes or no/ });
  const answers = page.getByRole('dialog', { name: 'Who said yes or no' });
  await answersRow.click();
  await answers.getByLabel('Person', { exact: false }).fill('fixture-a');
  await answers
    .getByLabel('Where they said it', { exact: false })
    .fill('Synthetic conversation record');
  await answers.getByRole('button', { name: 'Save answer', exact: true }).click();
  await expect(answers).toBeHidden();
  await expect(answersRow).toContainText('1 recorded');
  await answersRow.click();
  const records = page.getByRole('list', { name: 'Recent consent records' });
  await expect(records).toContainText('· Yes');
  await answers.getByLabel('Person', { exact: false }).fill('fixture-a');
  await answers.getByLabel('Where they said it', { exact: false }).fill('Changed their mind');
  await answers.getByLabel('Their answer').click();
  await page.getByRole('option', { name: 'No', exact: true }).click();
  await answers.getByRole('button', { name: 'Save answer', exact: true }).click();
  await expect(answers).toBeHidden();
  await answersRow.click();
  await expect(records).toContainText('· No');

  // Whether an action asks first is chosen on its own row, and leaves the others as they were.
  const replies = await openRoutine(page, 'Reply to mentions and comments');
  await chooseMode(replies, 'Ask me first');
  const posting = await openRoutine(page, 'Post on X and Reddit');
  await chooseMode(posting, 'Ask me first');
  await page.reload();
  await expect(posting.getByRole('radio', { name: 'Ask me first' })).toBeChecked();
  const [approvalPolicy] =
    await sql`SELECT approval_tools, enabled_tools FROM agents WHERE id=${agent.id}`;
  // What a new agent sends under its own name asks first from the start.
  expect(approvalPolicy.approval_tools.toSorted()).toEqual([
    'browser.submit',
    'email.send',
    'x.post',
    'x.reply',
    'x_dm.reply',
  ]);
  // Answering email came with the template and stays.
  expect(approvalPolicy.enabled_tools.toSorted()).toEqual([
    'browser.submit',
    'email.send',
    'x.reply',
  ]);
  await sql`UPDATE controls SET paused=false`;
  await sql`
    INSERT INTO action_intents(agent_id, action_type, payload, idempotency_key, decision, review_status)
    VALUES
      (${agent.id}, 'reply', '{"draft": "First fixture"}', 'accept-fixture', 'needs-approval', 'pending'),
      (${agent.id}, 'reply', '{"draft": "Second fixture"}', 'reject-fixture', 'needs-approval', 'pending')
  `;

  await page.reload();
  await openAgentPlace(page, 'needs you');
  const needsYou = page.getByRole('region', { name: 'Needs you' });
  const toApprove = needsYou.getByRole('article').filter({ hasText: 'First fixture' });
  await toApprove.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(toApprove).toHaveCount(0);
  const toReject = needsYou.getByRole('article').filter({ hasText: 'Second fixture' });
  await toReject.getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(toReject).toHaveCount(0);
  expect(
    await sql`SELECT idempotency_key AS key, review_status AS status FROM action_intents ORDER BY key`,
  ).toEqual([
    { key: 'accept-fixture', status: 'approved' },
    { key: 'reject-fixture', status: 'rejected' },
  ]);
  await page.goto('/approvals');
  await page.getByRole('radio', { name: 'Decided' }).click();
  const decided = page.getByRole('list', { name: 'Decisions' }).getByRole('listitem');
  await expect(decided.filter({ hasText: 'Approved' })).toHaveCount(1);
  await expect(decided.filter({ hasText: 'Rejected' })).toHaveCount(1);
});
