import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import postgres from 'postgres';

import { closeDb } from '@/lib/db';
import { claimJobs, completeJob } from '@/lib/queue/jobs';
import { startJobWorker } from '@/lib/queue/worker';
import { CHANNEL_EVENT_JOB, processChannelEventJob } from '@/lib/runtime/channels/ingest';
import { processSimulationJob } from '@/lib/runtime/execute';
import { processOutboundJob } from '@/lib/runtime/outbound/process';
import { CHANNEL_OUTBOUND_JOB } from '@/lib/runtime/outbound/types';
import { SIMULATION_JOB_TYPE } from '@/lib/runtime/simulation';
import type { ModelCall } from '@/lib/runtime/simulation';
import { FIXTURE_X_REPLY_POST } from '@/lib/runtime/x/fixture';
import { validateXPublication } from '@/lib/runtime/x/publication';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { validateXReplyApproval } from '@/lib/runtime/x/reply';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import { runDemoSeed } from '@/lib/seed';
import { DEMO_AGENTS, DEMO_INTENTS } from '@/lib/seed/ids';

import { completeRun } from './completed-run';
import { truncateWorkspaceFixtures } from './fixture-cleanup';
import {
  chooseMode,
  chooseOption,
  openAccessSection,
  openChannel,
  openRoutine,
  openSetting,
  openWorkspaceTab,
  saveSetting,
} from './workspace-nav';

const databaseUrl = 'postgres://orbit:orbit_dev@127.0.0.1:5432/orbit_test';
const sql = postgres(databaseUrl);

/** Runner-writable output; also mirror into Cursor artifacts when that path exists. */
const ARTIFACT_DIRS = (() => {
  const dirs = [path.resolve('test-results/approvals-artifacts')];
  const cursor = process.env.CURSOR_ARTIFACTS_DIR ?? '/opt/cursor/artifacts';
  try {
    mkdirSync(cursor, { recursive: true });
    dirs.push(cursor);
  } catch {
    // GitHub runners cannot write under /opt; keep the repo-relative dir only.
  }
  for (const dir of dirs) mkdirSync(dir, { recursive: true });
  return dirs;
})();

function artifactPath(name: string) {
  return path.join(ARTIFACT_DIRS[0], name);
}

async function screenshotToArtifacts(
  page: Page,
  name: string,
  options?: Parameters<Page['screenshot']>[0],
) {
  const primary = artifactPath(name);
  await page.screenshot({ ...options, path: primary });
  for (const dir of ARTIFACT_DIRS.slice(1)) {
    copyFileSync(primary, path.join(dir, name));
  }
}

test.beforeEach(async ({ page }) => {
  await truncateWorkspaceFixtures(
    sql,
    'web_citations, web_crawls, agent_firecrawl_credentials, agent_memory_evidence_revisions, agent_memories, person_relationship_notes, person_identity_changes, person_link_rejections, person_contacts, person_identities, people, evaluation_comparisons, evaluation_cases, agent_activity_events, follow_ups, outbound_actions, source_events, discovery_cursors, email_messages, email_threads, email_mailboxes, knowledge_chunks, knowledge_documents, knowledge_library_grants, knowledge_libraries, recipient_consents, introduction_proposals, policy_decisions, action_intents, usage_counters, simulation_runs, jobs, agent_credentials, x_reply_credentials, agent_configurations, agent_skills, agent_mcp_connections, skills, mcp_connections, sessions, agents, audit, login_attempts',
  );
  await sql`UPDATE controls SET paused=true`;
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

async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.evaluate((mode) => {
    localStorage.setItem('orbit-theme', mode);
    document.documentElement.dataset.theme = mode;
    window.dispatchEvent(new Event('orbit-theme-change'));
  }, theme);
}

async function preparePage(page: Page, theme: 'light' | 'dark') {
  await expect(page.locator('body')).toBeVisible();
  await setTheme(page, theme);
}

async function seedApprovals() {
  const agents = [];
  for (const name of ['Approval Screens', 'Second Agent']) {
    const [agent] = await sql`
      INSERT INTO agents(
        name, mission, lifecycle, budgets, enabled_tools, approval_tools, approval_on_reject
      )
      VALUES (
        ${name},
        'Capture approval UI screenshots.',
        'shadow',
        '{"dailySpendCents":null,"monthlySpendCents":null,"dailyRequests":1000,"monthlyRequests":10000,"dailyOutboundActions":100,"monthlyOutboundActions":1000,"maxConcurrentRuns":2,"maxToolStepsPerRun":8}'::jsonb,
        '[]'::jsonb,
        '["reply"]'::jsonb,
        'continue'
      )
      RETURNING id, name
    `;
    await sql`
      INSERT INTO agent_configurations(agent_id, version, config, actor)
      SELECT ${agent.id}, 1, config || jsonb_build_object('name', ${name}::text), 'local-admin@example.test' FROM templates WHERE id='support'
    `;
    agents.push(agent);
  }

  await sql`
    INSERT INTO action_intents(agent_id, action_type, payload, idempotency_key, decision, review_status)
    VALUES
      (${agents[0].id}, 'reply', '{"draft": "First draft", "reason": "Screenshot fixture"}', 'shot-pending-1', 'needs-approval', 'pending'),
      (${agents[0].id}, 'like', '{"draft": "Second draft", "reason": "Another pending item"}', 'shot-pending-2', 'needs-approval', 'pending'),
      (${agents[1].id}, 'repost', '{"draft": "Third draft", "reason": "Cross-agent pending"}', 'shot-pending-3', 'needs-approval', 'pending'),
      (${agents[0].id}, 'follow', '{"draft": null, "reason": "Approved history"}', 'shot-approved', 'suppressed', 'approved'),
      (${agents[0].id}, 'bookmark', '{"draft": null, "reason": "Rejected history"}', 'shot-rejected', 'suppressed', 'rejected')
  `;
  await sql`UPDATE action_intents SET reviewed_by='local-admin@example.test', reviewed_at=now() WHERE idempotency_key IN ('shot-approved', 'shot-rejected')`;
  return agents[0];
}

async function openAccessApprovals(page: Page) {
  await openWorkspaceTab(page, 'Settings');
  await openAccessSection(page, 'Ask me first');
  await expect(page.getByTestId('approval-settings')).toBeVisible();
}

test('Discovery keeps preview results with the tested query and reveals invalid polling limits', async ({
  page,
}) => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  try {
    await runDemoSeed();
  } finally {
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  }
  // An old bookmark of the discovery settings.
  await page.goto(`/agents/${DEMO_AGENTS.john}?tab=configure&config=discovery`);
  const discovery = page.getByRole('article', { name: 'Find conversations to join', exact: true });
  await expect(discovery).toBeVisible();
  await discovery.screenshot({ path: artifactPath('x-discovery-settings.png') });
  const source = await openSetting(discovery, 'What it searches for');

  await source.getByRole('textbox', { name: 'Search 1' }).fill('work-history');
  await source.getByRole('button', { name: 'Add search' }).click();
  const second = source.getByRole('group', { name: 'Search 2', exact: true });
  await second.getByRole('textbox').fill('work-history');
  await second.locator('summary').click();
  await second.getByLabel('Newer than (hours)').fill('0.25');
  await second.getByRole('button', { name: 'Try it' }).click();
  await expect(second.getByText('Filtered', { exact: true })).toBeVisible();
  await expect(second.getByRole('link', { name: /Open on X/ })).toHaveAttribute('target', '_blank');
  await expect(
    source.getByRole('group', { name: 'Search 1', exact: true }).getByRole('listitem'),
  ).toHaveCount(0);
  await second.screenshot({ path: artifactPath('x-discovery-inline-results.png') });
  await second.getByRole('textbox').fill('delivery');
  await expect(second.getByRole('heading', { name: 'Test results' })).toBeHidden();

  await source.getByRole('button', { name: 'Cancel', exact: true }).click();
  const pace = await openSetting(discovery, 'How often');
  const cap = pace.getByLabel('Posts to read each time, at most');
  await cap.fill('51');
  await pace.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(cap).toBeFocused();
});

test('John reviews a discovered X reply and sees its fixture delivery in History', async ({
  page,
}) => {
  test.setTimeout(120000);
  const originalDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = databaseUrl;
  const agentUrl = `/agents/${DEMO_AGENTS.john}`;
  const approvalsUrl = `/approvals?agent=${DEMO_AGENTS.john}`;
  const draft = 'Acme Worklog shows what changed and why. I can walk you through an example.';
  try {
    await runDemoSeed({ releaseGlobalPause: false });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(approvalsUrl);
    const proposal = page.locator('li.approvals-card').filter({ hasText: 'wants to reply on X' });
    await expect(proposal).toHaveCount(1);
    const postLink = { name: /^Their post on X/ };
    const postHref = `https://x.com/i/web/status/${FIXTURE_X_REPLY_POST.id}`;
    await expect(proposal.getByRole('link', postLink)).toHaveAttribute('href', postHref);
    await expect(proposal.getByRole('link', postLink)).toHaveAttribute('target', '_blank');
    await expect(proposal.getByText('@ops_lead', { exact: true })).toBeVisible();
    await expect(proposal.getByText(FIXTURE_X_REPLY_POST.text, { exact: true })).toBeVisible();
    const origin = await proposal
      .getByRole('link', { name: 'See how it got here' })
      .getAttribute('href');
    expect(origin).toBeTruthy();
    await proposal.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = proposal.getByRole('textbox', { name: 'Draft' });
    await editor.fill(draft);
    await expect(editor).toHaveAttribute('maxlength', '280');
    await screenshotToArtifacts(page, 'john-x-shadow-approval.png');
    await expect(proposal.getByRole('button', { name: 'Save & approve' })).toBeDisabled();
    await expect(
      page.getByText('Sending is off for every agent, so nothing can be approved right now.'),
    ).toBeVisible();

    // Older discovery proposals used the generic Reply action.
    await sql`UPDATE action_intents SET action_type='reply' WHERE id=${DEMO_INTENTS.johnXReply}`;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(agentUrl);
    await openWorkspaceTab(page, 'Approvals');
    const legacyProposal = page.locator(`#proposal-${DEMO_INTENTS.johnXReply}`);
    await expect(legacyProposal.getByText(/wants to reply to/i)).toBeVisible();
    await expect(legacyProposal.getByRole('link', postLink)).toHaveAttribute('href', postHref);
    await expect(legacyProposal.getByText('@ops_lead', { exact: true })).toBeVisible();
    await expect(
      legacyProposal.getByText(FIXTURE_X_REPLY_POST.text, { exact: true }),
    ).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await sql`UPDATE action_intents SET action_type=${X_REPLY_ACTION} WHERE id=${DEMO_INTENTS.johnXReply}`;

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(agentUrl);
    await openWorkspaceTab(page, 'Settings');
    await page.getByRole('button', { name: 'Go live', exact: true }).click();
    await expect(page.locator('#lifecycle .lifecycle-card.is-selected h3')).toHaveText('Live');
    const replies = await openRoutine(page, 'Reply to mentions and comments');
    await expect(replies.getByRole('radio', { name: 'Off', exact: true })).toBeVisible();
    await openChannel(page, 'X');
    await page.locator('#x-account summary').click();
    await expect(page.getByLabel('X user access token')).toHaveAccessibleDescription(
      'A user token with tweet.read, tweet.write and users.read access.',
    );
    await screenshotToArtifacts(page, 'john-x-channel-settings.png');

    await sql`UPDATE controls SET paused=false WHERE id=1`;
    await page.goto(approvalsUrl);
    await proposal.getByRole('button', { name: 'Edit', exact: true }).click();
    await editor.fill(draft);
    await proposal.getByRole('button', { name: 'Save & approve' }).click();
    await expect(
      page.getByTestId('approvals-page').getByText('Approved. It goes out shortly.'),
    ).toBeVisible();
    const resolved = page.getByRole('list', { name: 'Resolved approvals' });
    await expect(resolved.getByRole('link', postLink)).toHaveAttribute('href', postHref);
    await expect(resolved.getByText(FIXTURE_X_REPLY_POST.text, { exact: true })).toBeVisible();
    const workerId = 'browser-x-fixture';
    const [job] = await claimJobs({ workerId, types: [CHANNEL_OUTBOUND_JOB], limit: 1 });
    expect(job?.payload.agentId).toBe(DEMO_AGENTS.john);
    await processOutboundJob(job!, new AbortController().signal, {
      actionType: X_REPLY_ACTION,
      async prepareDelivery(tx, outbound, intent) {
        const error = await validateXReplyApproval(tx, intent);
        if (error) return { error };
        expect(outbound.body).toBe(draft);
        return {
          recipients: intent.recipients,
          provider: 'x-fixture',
          send: () => Promise.resolve({ ok: true, id: '90001', raw: { fixture: true } }),
        };
      },
    });
    await completeJob(job!.id, workerId);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(origin!);
    const activity = page.getByRole('region', { name: 'What it sent' });
    const outcome = activity.getByRole('listitem').filter({ hasText: 'Fixture X reply sent' });
    await expect(outcome.getByText('Reply ID 90001')).toBeVisible();
    await expect(outcome.getByRole('link', { name: 'View originating run' })).toHaveAttribute(
      'href',
      origin!,
    );
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await activity.scrollIntoViewIfNeeded();
    await screenshotToArtifacts(page, 'john-x-activity-mobile.png');
  } finally {
    await sql`UPDATE controls SET paused=true WHERE id=1`;
    await closeDb();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  }
});

test('Approvals page and agent approval settings screenshots', async ({ page }) => {
  test.setTimeout(240000);
  const agent = await seedApprovals();

  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/approvals', { waitUntil: 'load' });
    await preparePage(page, theme);
    await expect(page.getByTestId('approvals-page')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Approvals', exact: true })).toBeVisible();
    await screenshotToArtifacts(page, `approvals-pending-${theme}-desktop-1440x900.png`, {
      fullPage: true,
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await screenshotToArtifacts(page, `approvals-pending-${theme}-mobile-390x844.png`, {
      fullPage: true,
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('checkbox', { name: 'Select all requests' }).click();
    await expect(page.getByText(/selected$/)).toBeVisible();
    // Scroll so the last pending card clears the fixed bulk bar, then shoot the viewport.
    await page.locator('.approvals-bulk-spacer').scrollIntoViewIfNeeded();
    await screenshotToArtifacts(page, `approvals-bulk-${theme}-desktop-1440x900.png`, {
      fullPage: false,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.approvals-bulk-spacer').scrollIntoViewIfNeeded();
    await screenshotToArtifacts(page, `approvals-bulk-${theme}-mobile-390x844.png`, {
      fullPage: false,
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/agents/${agent.id}`, { waitUntil: 'load' });
    await preparePage(page, theme);
    await openAccessApprovals(page);
    const approvalSettings = page.getByTestId('approval-settings');
    await approvalSettings.scrollIntoViewIfNeeded();
    const spend = page.locator('.approval-spend-field');
    await spend.scrollIntoViewIfNeeded();
    const spendBox = await spend.boundingBox();
    if (spendBox) {
      await screenshotToArtifacts(page, `spend-field-only-${theme}.png`, {
        clip: {
          x: Math.max(0, spendBox.x - 12),
          y: Math.max(0, spendBox.y - 40),
          width: Math.min(420, spendBox.width + 24),
          height: spendBox.height + 64,
        },
      });
      if (theme === 'light') {
        await screenshotToArtifacts(page, 'spend-field-only.png', {
          clip: {
            x: Math.max(0, spendBox.x - 12),
            y: Math.max(0, spendBox.y - 40),
            width: Math.min(420, spendBox.width + 24),
            height: spendBox.height + 64,
          },
        });
      }
    }
    // Capture the Access workbench with Approvals section active (nav + panel).
    await screenshotToArtifacts(page, `agent-approval-settings-${theme}-desktop-1440x900.png`, {
      fullPage: false,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await openAccessApprovals(page);
    await screenshotToArtifacts(page, `agent-approval-settings-${theme}-mobile-390x844.png`, {
      fullPage: false,
    });
  }

  await sql`DELETE FROM action_intents WHERE review_status = 'pending'`;
  for (const theme of ['light', 'dark'] as const) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/approvals', { waitUntil: 'load' });
    await preparePage(page, theme);
    await expect(page.getByTestId('approvals-empty')).toBeVisible();
    await screenshotToArtifacts(page, `approvals-empty-${theme}-desktop-1440x900.png`, {
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await screenshotToArtifacts(page, `approvals-empty-${theme}-mobile-390x844.png`, {
      fullPage: true,
    });
  }

  // Keep canonical artifact names for the PR summary.
  await page.setViewportSize({ width: 1440, height: 900 });
  // Restore pending items for the canonical pending shot.
  await sql`
    INSERT INTO action_intents(agent_id, action_type, payload, idempotency_key, decision, review_status)
    VALUES
      (${agent.id}, 'reply', '{"draft": "Desktop draft", "reason": "Screenshot fixture"}', 'shot-canonical', 'needs-approval', 'pending')
  `;
  await page.goto('/approvals', { waitUntil: 'load' });
  await preparePage(page, 'light');
  await screenshotToArtifacts(page, 'approvals-page-desktop-1440x900.png', { fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await screenshotToArtifacts(page, 'approvals-page-mobile-390x844.png', { fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/agents/${agent.id}`, { waitUntil: 'load' });
  await preparePage(page, 'light');
  await openAccessApprovals(page);
  await screenshotToArtifacts(page, 'agent-approval-settings-desktop-1440x900.png', {
    fullPage: false,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await openAccessApprovals(page);
  await screenshotToArtifacts(page, 'agent-approval-settings-mobile-390x844.png', {
    fullPage: false,
  });
});

test('Playground sends a suspended run to Approvals and resumes with no repeat inference', async ({
  page,
}) => {
  const agent = await seedApprovals();
  await sql`DELETE FROM action_intents`;
  await sql`UPDATE controls SET paused=false`;
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalOpenRouterKey = process.env.OPENROUTER_API_KEY;
  process.env.DATABASE_URL = databaseUrl;
  process.env.OPENROUTER_API_KEY = 'playwright-approval-fixture';
  let modelCalls = 0;
  const workerId = 'playwright-approval-worker';
  const startWorker = () =>
    startJobWorker({
      workerId,
      pollMs: 40,
      leaseMs: 5000,
      handlers: {
        [SIMULATION_JOB_TYPE]: async (job, signal) => {
          await processSimulationJob(
            job.payload,
            () => async () => {
              modelCalls++;
              return {
                decision: {
                  relevant: true,
                  priority: 0.6,
                  reason: 'Playwright review fixture',
                  actions: [
                    { type: 'reply', reason: 'Review this reply', draft: 'Original draft' },
                  ],
                },
                inputTokens: 3,
                outputTokens: 2,
              };
            },
            signal,
            { jobId: job.id, workerId },
          );
        },
      },
    });

  let worker = startWorker();

  try {
    await page.goto(`/agents/${agent.id}`);
    await openWorkspaceTab(page, 'Try it out');
    await page.locator('.playground-options > summary').click();
    await page.getByLabel('Who it is talking to', { exact: true }).fill('browser-recipient');
    await page.getByRole('textbox', { name: 'Message or post' }).fill('Please review my reply');
    await page.getByRole('button', { name: 'Submit' }).click();
    await expect(
      page.locator('.playground-conversation').getByText('Waiting for you', { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Stop watching', exact: true }),
    ).not.toBeVisible();
    const [waiting] = await sql`
      SELECT r.id, r.job_id, j.status AS job_status, j.claim_expires_at
      FROM simulation_runs r JOIN jobs j ON j.id=r.job_id
      WHERE r.agent_id=${agent.id} AND r.status='awaiting_approval'
    `;
    expect(waiting.job_status).toBe('completed');
    expect(waiting.claim_expires_at).toBeNull();
    expect(modelCalls).toBe(2);
    await worker.stop();

    await page.getByRole('link', { name: 'Review what it wants to do' }).click();
    await expect(page).toHaveURL(new RegExp(`run=${waiting.id}$`));
    const pending = page.getByRole('list', { name: 'Pending approvals' });
    await expect(pending).toContainText('browser-recipient');
    await pending.getByRole('button', { name: 'Edit', exact: true }).click();
    await pending.getByRole('textbox', { name: 'Draft' }).fill('Approved in the browser');
    await pending.getByRole('button', { name: 'Save & approve' }).click();

    const history = page.getByRole('list', { name: 'Resolved approvals' });
    await expect(history).toContainText('Approved in the browser');
    const [queued] = await sql`SELECT status FROM simulation_runs WHERE id=${waiting.id}`;
    expect(queued.status).toBe('queued');
    worker = startWorker();
    await history.getByRole('link', { name: 'See how it got here' }).click();
    const run = page.locator(`#run-${waiting.id}`);
    await expect(run.locator(':scope > summary').getByText('Done', { exact: true })).toBeVisible();
    await expect(run).toContainText('Approved in the browser');
    const [completed] =
      await sql`SELECT job_id, result FROM simulation_runs WHERE id=${waiting.id}`;
    expect(completed.job_id).not.toBe(waiting.job_id);
    expect(completed.result.steps).toHaveLength(2);
    expect(modelCalls).toBe(2);
  } finally {
    await worker.stop();
    if (originalOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = originalOpenRouterKey;
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  }
});

test('bulk limits and agent filters clear discarded edits without a hydration error', async ({
  page,
}) => {
  const agent = await seedApprovals();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.clock.setFixedTime(new Date(Date.now() + 3 * 86_400_000));
  await page.goto('/approvals');
  const reply = page.getByRole('listitem').filter({
    has: page.getByRole('checkbox', { name: 'Select: Approval Screens wants to reply' }),
  });
  await reply.getByRole('checkbox').check();
  await reply.getByRole('button', { name: 'Edit', exact: true }).click();
  await reply.getByRole('textbox', { name: 'Draft' }).fill('Unsaved text');
  await expect(page.getByRole('button', { name: 'Bulk approve' })).toBeDisabled();

  const filters = page.getByRole('combobox', { name: 'Filter by agent' });
  await filters.click();
  await page.getByRole('option', { name: 'Second Agent' }).click();
  await expect(reply).toHaveCount(0);
  await filters.click();
  await page.getByRole('option', { name: 'All agents' }).click();
  await reply.getByRole('checkbox').check();
  await expect(page.getByRole('button', { name: 'Bulk approve' })).toBeEnabled();

  await sql`
    INSERT INTO action_intents(agent_id, action_type, payload, idempotency_key, decision, review_status)
    SELECT ${agent.id}, 'reply', '{}', 'batch-fixture-' || n, 'needs-approval', 'pending'
    FROM generate_series(1,51) AS s(n)
  `;
  await page.reload();
  await page.getByRole('checkbox', { name: 'Select up to 50 requests' }).check();
  await expect(page.getByText('50 selected')).toBeVisible();
  await page.getByRole('button', { name: 'Bulk reject' }).click();
  await expect(
    page.getByTestId('approvals-page').getByText('50 requests rejected.', { exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test('two X accounts expose isolated settings and a practice preview', async ({ page }) => {
  const priorDb = process.env.DATABASE_URL;
  const priorKey = process.env.ORBIT_ENCRYPTION_KEY;
  const priorInference = process.env.OPENROUTER_API_KEY;
  process.env.DATABASE_URL = databaseUrl;
  process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
  process.env.OPENROUTER_API_KEY = 'fixture-inference';
  const john = `/agents/${DEMO_AGENTS.john}?tab=x-channel`;
  const sarah = `/agents/${DEMO_AGENTS.sarah}?tab=x-channel`;
  try {
    await runDemoSeed();
    await sql`UPDATE x_reply_credentials SET revoked_at=NULL WHERE agent_id IN (${DEMO_AGENTS.john},${DEMO_AGENTS.sarah})`;
    await sql`UPDATE agents SET budgets = budgets || '{"maxConcurrentRuns": 8}'::jsonb WHERE id=${DEMO_AGENTS.john}`;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(john);
    await preparePage(page, 'light');
    const account = page.locator('#x-account');
    await expect(account.getByRole('heading', { name: '@orbit_lantern' })).toBeVisible();
    await expect(account.getByText('User token connected')).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /X has approved AI replies/ })).toHaveAttribute(
      'required',
      '',
    );
    const publishing = await openRoutine(page, 'Publish posts');
    // A draft only makes sense once the agent may write posts.
    await expect(publishing.getByRole('button', { name: 'Draft one now' })).toHaveCount(0);
    await chooseMode(publishing, 'Ask me first');
    const rhythm = await openSetting(publishing, 'How often');
    await rhythm.getByRole('radio', { name: /^At a fixed interval/ }).check();
    await chooseOption(rhythm.getByRole('combobox', { name: 'Post' }), '24');
    await saveSetting(rhythm);
    await expect(publishing.getByRole('button', { name: /^How often/ })).toContainText('Every day');
    await expect(publishing.getByRole('button', { name: 'Draft one now' })).toBeEnabled();
    const facts = await openSetting(publishing, 'Facts it may share');
    await facts.getByRole('textbox').fill('Public changelogs explain what shipped and when.');
    await saveSetting(facts);
    await expect(publishing.getByText('Public changelogs explain what shipped')).toBeVisible();
    const mentions = await openRoutine(page, 'Reply to mentions and comments');
    await chooseMode(mentions, 'Ask me first');
    await sql`UPDATE x_reply_credentials SET mentions_polled_at=now(),
      mentions_poll_result='X denied mention access. Check app permissions and API access.' WHERE agent_id=${DEMO_AGENTS.john}`;
    await page.reload();
    const pollStatus = mentions.getByText(/X denied mention access/);
    await expect(pollStatus).toBeVisible();
    await screenshotToArtifacts(page, 'x-lantern-desktop.png');

    await openRoutine(page, 'Publish posts');
    await publishing.getByRole('button', { name: 'Draft one now' }).click();
    await expect(page.getByText(/^Writing a draft/)).toBeVisible();
    const worker = 'browser-x-publication-fixture';
    const [eventJob] = await claimJobs({ workerId: worker, types: [CHANNEL_EVENT_JOB] });
    expect(eventJob?.payload.agentId).toBe(DEMO_AGENTS.john);
    await processChannelEventJob(eventJob!);
    await completeJob(eventJob!.id, worker);
    const [source] =
      await sql`SELECT run_id FROM source_events WHERE agent_id=${DEMO_AGENTS.john} AND payload->>'kind'='publication'`;
    const draft = 'Share a changelog entry with the date, what shipped, and the audience it helps.';
    const inference: ModelCall = Object.assign<ModelCall, Pick<ModelCall, 'quote'>>(
      async ({ stage, grounded, useMemory }) => ({
        decision: {
          relevant: true,
          priority: 1,
          reason: 'Share a public tip.',
          ...(grounded && { answer: null, citations: [] }),
          ...(useMemory && { memoryCitations: [] }),
          actions: [
            {
              type: X_POST_ACTION,
              draft: stage === 'main' ? draft : null,
              reason: 'Publish a practical tip.',
            },
          ],
        },
        inputTokens: 1,
        outputTokens: 1,
        costMicros: 1,
      }),
      {
        quote: async () => ({
          upperBoundMicros: 1,
          endpoint: 'fixture',
          maxPrice: { prompt: 0, completion: 0, request: 0 },
        }),
      },
    );
    await processSimulationJob({ runId: source!.run_id }, () => inference);
    const [preview] = await sql`SELECT result FROM simulation_runs WHERE id=${source!.run_id}`;
    expect(preview?.result.error).toBeNull();
    const inbox = `/approvals?agent=${DEMO_AGENTS.john}&run=${source!.run_id}`;
    await page.goto(inbox);
    await expect(page.getByText(draft, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Draft', { exact: true }).fill('界'.repeat(141));
    await expect(page.getByText('282 / 280 weighted characters')).toBeVisible();
    await screenshotToArtifacts(page, 'x-post-shadow-preview.png');

    const [shadowDelivery] =
      await sql`SELECT id FROM outbound_actions WHERE agent_id=${DEMO_AGENTS.john}`;
    expect(shadowDelivery).toBeUndefined();
    // The run that wrote the post still waits for its decision.
    await completeRun(sql, DEMO_AGENTS.john);
    await page.goto(`/agents/${DEMO_AGENTS.john}?tab=access`);
    await page.getByRole('button', { name: 'Go live', exact: true }).click();
    await expect(page.locator('#lifecycle .lifecycle-card.is-selected h3')).toHaveText('Live');
    await sql`UPDATE controls SET paused=false WHERE id=1`;
    await page.goto(inbox);
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(
      page.getByText('Approved. It goes out shortly.', { exact: true }).first(),
    ).toBeVisible();
    const [sendJob] = await claimJobs({ workerId: worker, types: [CHANNEL_OUTBOUND_JOB] });
    expect(sendJob?.payload.agentId).toBe(DEMO_AGENTS.john);
    await processOutboundJob(sendJob!, new AbortController().signal, {
      actionType: X_POST_ACTION,
      async prepareDelivery(tx, _outbound, intent) {
        const error = await validateXPublication(tx, intent);
        if (error) return { error };
        expect(intent.payload.accountId).toBe('50101');
        return {
          recipients: [],
          send: () => Promise.resolve({ ok: true, id: '95001', raw: { fixture: true } }),
        };
      },
    });
    await completeJob(sendJob!.id, worker);
    await page.goto(`/agents/${DEMO_AGENTS.john}?run=${source!.run_id}`);
    const delivery = page.getByRole('region', { name: 'What it sent' });
    await expect(delivery.getByText('X post sent', { exact: true })).toBeVisible();
    await expect(delivery.getByText('Post ID 95001', { exact: true })).toBeVisible();
    await expect(delivery.getByRole('link', { name: 'View published post on X' })).toHaveAttribute(
      'href',
      'https://x.com/i/web/status/95001',
    );
    await screenshotToArtifacts(page, 'x-post-fixture-activity.png');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(sarah);
    await preparePage(page, 'dark');
    await expect(account.getByRole('heading', { name: '@orbit_compass' })).toBeVisible();
    await expect(account.getByText('User token connected')).toBeVisible();
    await expect(page.getByText('@orbit_lantern', { exact: false })).toHaveCount(0);
    // What John was set to do does not carry over.
    const replies = await openRoutine(page, 'Reply to mentions and comments');
    await expect(replies.getByRole('radio', { name: 'Off', exact: true })).toBeChecked();
    const posts = await openRoutine(page, 'Publish posts');
    await expect(posts.getByRole('button', { name: /^How often/ })).toContainText('Only when');
    const posting = await openSetting(posts, 'What to post about');
    await posting.getByRole('textbox').focus();
    await page.keyboard.press('Tab');
    await expect(posting.getByRole('button', { name: 'Cancel' })).toBeFocused();
    expect((await new AxeBuilder({ page }).include('[role=dialog]').analyze()).violations).toEqual(
      [],
    );
    await page.keyboard.press('Escape');
    expect(
      (await new AxeBuilder({ page }).include('.routine-browser').analyze()).violations,
    ).toEqual([]);
    for (const width of [320, 768, 1024]) {
      await page.setViewportSize({ width, height: 844 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(sarah);
    await account.scrollIntoViewIfNeeded();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await account.screenshot({ path: artifactPath('x-compass-mobile-dark.png') });
    expect((await new AxeBuilder({ page }).include('.channel-page').analyze()).violations).toEqual(
      [],
    );
    for (const width of [320, 768, 1024]) {
      await page.setViewportSize({ width, height: 844 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    }

    await page.route('https://x.com/i/oauth2/authorize**', async (route) => {
      const params = new URL(route.request().url()).searchParams;
      expect(params.get('client_id')).toBe('fixture-web-client');
      expect(params.get('code_challenge_method')).toBe('S256');
      const challenge = params.get('code_challenge');
      const state = params.get('state');
      expect(challenge).toMatch(/^[\w-]{43}$/);
      expect(state).toMatch(/^[\w-]{43}$/);
      const callback = new URL('/api/x/oauth/callback', 'http://127.0.0.1:3002');
      expect(params.get('redirect_uri')).toBe(callback.href);
      callback.search = new URLSearchParams({
        state: state!,
        code: `fixture-${challenge}`,
      }).toString();
      const cancellation = new URL(callback);
      cancellation.search = new URLSearchParams({
        state: state!,
        error: 'access_denied',
      }).toString();
      await route.fulfill({
        contentType: 'text/html',
        body: `<a href="${callback.href.replaceAll('&', '&amp;')}">Authorize Orbit</a>
<a href="${cancellation.href.replaceAll('&', '&amp;')}">Cancel authorization</a>`,
      });
    });
    await page.getByRole('button', { name: 'Reconnect with X', exact: true }).click();
    await page.waitForURL('https://x.com/i/oauth2/authorize**');
    const callback = page.waitForRequest('**/api/x/oauth/callback?**');
    const completed = page.waitForRequest(`**${sarah}&xConnection=connected`);
    await page.getByRole('link', { name: 'Authorize Orbit', exact: true }).click();
    const callbackRequest = await callback;
    expect(callbackRequest.isNavigationRequest()).toBe(true);
    const callbackHeaders = await callbackRequest.allHeaders();
    expect(callbackHeaders.cookie).toContain('orbit-x-oauth=');
    expect(callbackHeaders.cookie).not.toContain('orbit-session=');
    expect((await callbackRequest.response())?.status()).toBe(200);
    const completedRequest = await completed;
    expect(await completedRequest.headerValue('cookie')).toContain('orbit-session=');
    expect(await completedRequest.headerValue('referer')).toBeNull();
    await expect(page).toHaveURL(`${sarah}&xConnection=connected`);
    await expect(account.getByRole('heading', { name: '@orbit_spare' })).toBeVisible();
    await expect(account.getByText('OAuth connected')).toBeVisible();
    await expect(page.getByText(/@orbit_lantern|@orbit_compass/)).toHaveCount(0);
    expect((await page.request.get(callbackRequest.url())).status()).toBe(400);

    await page.getByRole('button', { name: 'Reconnect with X', exact: true }).click();
    await page.getByRole('link', { name: 'Cancel authorization', exact: true }).click();
    await expect(page).toHaveURL(`${sarah}&xConnection=cancelled`);
    await expect(
      page.getByRole('status').filter({ hasText: 'X authorization cancelled.' }),
    ).toBeVisible();
    await expect(account.getByRole('heading', { name: '@orbit_spare' })).toBeVisible();
    await expect(account.getByText('OAuth connected')).toBeVisible();
  } finally {
    if (priorDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = priorDb;
    if (priorKey === undefined) delete process.env.ORBIT_ENCRYPTION_KEY;
    else process.env.ORBIT_ENCRYPTION_KEY = priorKey;
    if (priorInference === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = priorInference;
  }
});

test('X publishing shows account formats and saves a flexible editorial policy', async ({
  page,
}) => {
  const agent = await seedApprovals();
  await sql`INSERT INTO x_reply_credentials(agent_id,user_id,username,encrypted_token,oauth_scopes)
    VALUES(${agent.id},'880010','editorial_fixture','unusable',ARRAY['tweet.read','tweet.write','users.read'])
    ON CONFLICT(agent_id) DO UPDATE SET revoked_at=NULL,oauth_scopes=excluded.oauth_scopes`;
  await page.goto('/agents/' + agent.id + '?tab=routines');
  const form = await openRoutine(page, 'Publish posts');
  await chooseMode(form, 'Ask me first');
  const rhythm = await openSetting(form, 'How often');
  await rhythm.getByRole('radio', { name: /^A few times a week/ }).check();
  await rhythm.getByLabel('At least per week').fill('2');
  await saveSetting(rhythm);
  await expect(form.getByRole('button', { name: /^How often/ })).toContainText('2 to 5 a week');
  const topics = await openSetting(form, 'Topics and formats');
  await expect(topics.getByLabel('Threads', { exact: true })).toBeVisible();
  await expect(topics.getByLabel('Images with a description')).toHaveCount(0);
  await expect(topics.getByLabel('Long posts', { exact: true })).toHaveCount(0);
  await topics.screenshot({ path: artifactPath('x-editorial-before-configuration.png') });
  await topics.getByLabel('Threads', { exact: true }).check();
  await topics.getByLabel('Topics', { exact: true }).fill('Open source infrastructure');
  await topics
    .getByLabel('Mix of formats')
    .fill('Mostly short takes; an occasional sourced link or thread');
  await saveSetting(topics);
  const hours = await openSetting(form, 'Time of day');
  await hours.getByLabel('Timezone').fill('Europe/London');
  await saveSetting(hours);
  // Each of these saved on its own and left the others as they were.
  await expect
    .poll(async () => {
      const [latest] =
        await sql`SELECT config FROM agent_configurations WHERE agent_id=${agent.id} ORDER BY version DESC LIMIT 1`;
      return latest?.config?.routines?.['x.publication']?.editorialPolicy;
    })
    .toMatchObject({
      topics: 'Open source infrastructure',
      timezone: 'Europe/London',
      weeklyMinimum: 2,
      formats: ['thread'],
    });
  await page.reload();
  await openSetting(form, 'Topics and formats');
  await expect(topics.getByLabel('Threads', { exact: true })).toBeChecked();
  await expect(topics.getByLabel('Topics', { exact: true })).toHaveValue(
    'Open source infrastructure',
  );
  await page.keyboard.press('Escape');
  await form.screenshot({ path: artifactPath('x-editorial-after-configuration.png') });
});

test('paused X reply review opens the right composer, then confirms wording edited on X', async ({
  page,
  context,
}) => {
  test.slow();
  const agent = await seedApprovals();
  const agentId: string = agent.id;
  await sql`update agents set lifecycle='paused' where id=${agentId}`;
  for (const [accountId, wording] of [
    ['203', 'A reply to an unproductive conversation.'],
    ['202', 'Try another opening.'],
    ['201', 'Keep the opening and add two facts.'],
  ]) {
    const [run] = await sql`insert into simulation_runs
      (agent_id, configuration_id, origin, channel, status, input, actor, expires_at, result)
      select ${agentId}, id, 'discovery', 'x', 'completed', 'Fixture thread about an audit trail.',
        'fixture-review', now(), jsonb_build_object('steps', '[]'::jsonb, 'error', null, 'actions', jsonb_build_array(
          jsonb_build_object('type', 'reply', 'draft', ${wording!}::text,
            'reason', 'The author asks how to keep an audit trail.', 'policy', 'suppressed')))
      from agent_configurations where agent_id=${agentId} returning id`;
    await sql`insert into source_events (agent_id, provider, provider_event_id, account_id, thread_id,
      payload, text, author_id, author_username, run_id)
      values (${agentId}, 'x', '555100', ${accountId!}, '555000', '{}', 'Fixture thread about an audit trail.',
        '555101','fixture-author', ${run!.id})`;
  }

  await page.goto('/agents/' + agentId + '?tab=x-channel');
  const account = page.locator('#x-account');
  const byHand = account.getByRole('switch', { name: 'I post the replies myself' });
  if (!(await byHand.isVisible())) await account.locator('summary').click();
  await byHand.click();
  await expect(byHand).toBeChecked();
  await account.getByRole('link', { name: 'X Reply Review' }).click();

  const group = page.getByRole('region', { name: 'X post 555100' });
  await expect(group.getByText('@fixture-author')).toBeVisible();
  await expect(group.getByRole('link', { name: 'View original thread on X' })).toHaveAttribute(
    'href',
    'https://x.com/i/web/status/555000',
  );
  await expect(group.getByRole('article')).toHaveCount(3);
  await expect(group.locator('.x-review-draft-disclosure[open]')).toHaveCount(1);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const draft = group
    .getByRole('article')
    .filter({ hasText: 'Keep the opening and add two facts.' });
  const disclosure = draft.locator('.x-review-draft-disclosure');
  await group.locator('.x-review-draft-disclosure[open] > summary').click();
  await disclosure.locator(':scope > summary').focus();
  await page.keyboard.press('Enter');
  await expect(draft.getByLabel('Reply to open on X')).toBeVisible();
  await expect(draft.getByRole('button', { name: 'Save edit' })).toBeDisabled();
  await group.getByText('@fixture-author', { exact: true }).click();
  await group.screenshot({
    path: artifactPath('manual-x-reply-pending-desktop.png'),
    style: '.toast-viewport { visibility: hidden; }',
  });
  const longReply = 'A longer reply for manual review. '.repeat(12).trim();
  await draft.getByLabel('Reply to open on X').fill(longReply);
  await draft.getByRole('button', { name: 'Save edit' }).click();
  await expect(draft.getByText('Edit saved in Orbit')).toBeVisible();
  await expect(draft.getByRole('button', { name: 'Open in X' })).toBeEnabled();
  await group.screenshot({ path: artifactPath('manual-x-reply-long-draft.png') });
  await draft.getByLabel('Reply to open on X').fill('Keep the opening and add one fact.');
  await expect(draft.getByText('Unsaved changes')).toBeVisible();
  await disclosure.locator(':scope > summary').click();
  await disclosure.locator(':scope > summary').click();
  await expect(draft.getByLabel('Reply to open on X')).toHaveValue(
    'Keep the opening and add one fact.',
  );
  await draft.getByRole('button', { name: 'Save edit' }).click();
  await expect(draft.getByText('Edit saved in Orbit')).toBeVisible();

  await context.route('https://x.com/intent/tweet?*', async (route) => {
    await route.fulfill({
      contentType: 'text/html',
      body: `<h1>Fixture X composer</h1><label for="reply">Reply</label><textarea id="reply"></textarea>
        <button type="button" onclick="document.querySelector('output').textContent='Fixture reply published'">Post reply</button>
        <output></output><script>document.querySelector('textarea').value=new URL(location.href).searchParams.get('text')</script>`,
    });
  });
  const [composer] = await Promise.all([
    page.waitForEvent('popup'),
    draft.getByRole('button', { name: 'Open in X' }).click(),
  ]);
  await expect(composer.getByRole('heading', { name: 'Fixture X composer' })).toBeVisible();
  const intent = new URL(composer.url());
  expect(intent.searchParams.get('in_reply_to')).toBe('555100');
  expect(intent.searchParams.get('text')).toBe('Keep the opening and add one fact.');
  await composer.close();
  await expect(draft.getByText('Opened on X · Pending')).toBeVisible();
  expect(await sql`select * from x_reply_review_outcomes where agent_id=${agentId}`).toHaveLength(
    0,
  );

  await page.reload();
  await expect(draft.getByText('Opened on X · Pending')).toBeVisible();
  if ((await disclosure.getAttribute('open')) === null)
    await disclosure.locator(':scope > summary').click();
  const [reopened] = await Promise.all([
    page.waitForEvent('popup'),
    draft.getByRole('button', { name: 'Open in X' }).click(),
  ]);
  await reopened.getByLabel('Reply', { exact: true }).fill('Keep the opening.');
  await reopened.getByRole('button', { name: 'Post reply' }).click();
  await expect(reopened.getByText('Fixture reply published')).toBeVisible();
  await reopened.close();
  if ((await disclosure.getAttribute('open')) === null)
    await disclosure.locator(':scope > summary').click();
  expect(await sql`select * from x_reply_review_outcomes where agent_id=${agentId}`).toHaveLength(
    0,
  );
  await draft.getByText('Confirm posted', { exact: true }).click();
  await expect(draft.getByLabel('Final wording on X')).toHaveValue(
    'Keep the opening and add one fact.',
  );
  await draft.getByLabel('Final wording on X').fill('Keep the opening.');
  await group.getByText('@fixture-author', { exact: true }).click();
  await group.screenshot({
    path: artifactPath('manual-x-reply-confirm-desktop.png'),
    style: '.toast-viewport { visibility: hidden; }',
  });
  for (const width of [768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await setTheme(page, 'dark');
    await expect(draft.getByLabel('Final wording on X')).toHaveValue('Keep the opening.');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await group.screenshot({
      path: artifactPath('manual-x-reply-confirm-' + width + '.png'),
      style: '.toast-viewport, .console-topbar { visibility: hidden; }',
    });
  }
  expect(
    (await new AxeBuilder({ page }).include('.x-review-workbench').analyze()).violations,
  ).toEqual([]);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await setTheme(page, 'light');
  await draft
    .getByLabel('Published reply URL (optional)')
    .fill('https://x.com/fixture/status/555123');
  await draft.getByRole('button', { name: 'Record posted reply' }).click();

  await expect(group.getByRole('article')).toHaveCount(2);
  const sibling = group.getByRole('article').filter({ hasText: 'Try another opening.' });
  if ((await sibling.locator('.x-review-draft-disclosure').getAttribute('open')) === null)
    await sibling.locator('.x-review-draft-disclosure > summary').click();
  await expect(sibling.getByLabel('Reply to open on X')).toBeVisible();
  await expect(sibling.getByText('Reply already posted')).toBeVisible();
  await expect(sibling.getByRole('button', { name: 'Open in X' })).toBeDisabled();
  await sibling.getByRole('button', { name: 'Dismiss draft' }).click();
  await expect(group.getByRole('article')).toHaveCount(1);
  const rejected = group
    .getByRole('article')
    .filter({ hasText: 'A reply to an unproductive conversation.' });
  if ((await rejected.locator('.x-review-draft-disclosure').getAttribute('open')) === null)
    await rejected.locator('.x-review-draft-disclosure > summary').click();
  await rejected.locator('.x-review-reject > summary').click();
  await rejected.getByRole('combobox', { name: 'Reason (optional)' }).click();
  await page.getByRole('option', { name: 'Wrong conversation' }).click();
  await rejected.getByLabel('Review note (optional)').fill('This thread is bait.');
  await rejected.getByRole('button', { name: 'Reject draft', exact: true }).click();
  await expect(page.getByText('No drafts awaiting review.')).toBeVisible();
  await page.getByRole('link', { name: 'Review history' }).click();
  await expect(draft.getByText('Reviewer-confirmed')).toBeVisible();
  await expect(
    draft.locator('.x-review-outcome').getByText('Keep the opening and add one fact.'),
  ).toBeVisible();
  await expect(draft.getByText('Keep the opening.', { exact: true })).toBeVisible();
  await expect(draft.getByRole('link', { name: 'View published reply on X' })).toHaveAttribute(
    'href',
    'https://x.com/i/web/status/555123',
  );
  await expect(sibling.getByText('Dismissed', { exact: true })).toBeVisible();
  await expect(group.getByText('Wrong conversation', { exact: true })).toBeVisible();
  await expect(group.getByText('This thread is bait.')).toBeVisible();
  await expect(draft.getByText('Confirmed by a reviewer · Not verified by X')).toBeVisible();
  await group.screenshot({ path: artifactPath('manual-x-reply-review.png') });
  expect(await sql`select * from outbound_actions where agent_id=${agentId}`).toHaveLength(0);
  expect((await sql`select lifecycle from agents where id=${agentId}`)[0]?.lifecycle).toBe(
    'paused',
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(group).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
