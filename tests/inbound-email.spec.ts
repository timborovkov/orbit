import { randomUUID } from 'node:crypto';

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';

import { capturePage } from './screenshot';
import { openActivity, openChannel, openWorkspaceTab } from './workspace-nav';

test('the admin can enable Sarah’s inbox and inspect a draft on mobile', async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(60_000);
  const sql = postgres(
    process.env.TEST_DATABASE_URL ?? 'postgres://orbit:orbit_dev@localhost:5432/orbit_test',
  );
  const agentId = randomUUID();
  const threadId = randomUUID();
  const subject = 'Invoice history fixture';
  try {
    await sql`TRUNCATE sessions, login_attempts`;
    await sql`INSERT INTO agents(id,name,mission,budgets) VALUES (${agentId},'Sarah','Answer email','{}'::jsonb)`;
    const [version] = await sql`INSERT INTO agent_configurations(agent_id,version,config,actor)
      SELECT ${agentId},1,config || '{"name":"Sarah"}'::jsonb,'fixture' FROM templates WHERE id='support' RETURNING id`;

    const url = `/agents/${agentId}?tab=email`;
    await page.goto(url);
    await expect(page).toHaveURL(/\/login/);
    await page.getByLabel(/^Email/).fill('admin@example.com');
    await page.getByLabel(/^Password/).fill('test-only-password-123456');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

    // Email stays out of the Inbox until it is set up.
    await page.goto(`/agents/${agentId}`);
    await openWorkspaceTab(page, 'Approvals');
    await expect(page.getByRole('tab', { name: /^Email/ })).toHaveCount(0);
    await openChannel(page, 'Email');
    await expect(page.getByRole('tab', { name: /^Email/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.getByRole('button', { name: 'Create address' }).click();
    const address = page.locator('.channel-page .email-address');
    await expect(address).toHaveText(/@inbound\.example\.test$/);
    const assigned = await address.innerText();
    await page.getByRole('button', { name: 'Turn off email' }).click();
    await page.getByRole('button', { name: 'Turn on email' }).click();
    await expect(address).toHaveText(assigned);
    await expect(page.getByRole('button', { name: 'Turn off email' })).toBeVisible();

    const emailRoutine = await openActivity(page, 'Reply to email');
    await expect(emailRoutine.getByRole('radio', { name: /^Ask me first/ })).toBeChecked();
    await expect(emailRoutine.getByLabel('Wait before replying (seconds)')).toHaveValue('60');
    await openChannel(page, 'X');
    const discovery = page.getByRole('region', { name: 'Find conversations to join', exact: true });
    const discoverySummary = discovery.locator('summary').first();
    await expect(discovery.getByLabel('Search every (minutes)')).toBeHidden();
    await discoverySummary.focus();
    await discoverySummary.press('Enter');
    // The settings follow once the activity is on.
    await expect(discovery.getByLabel('Search every (minutes)')).toBeHidden();
    await discovery.getByRole('radio', { name: /^Ask me first/ }).check();
    await discovery.locator('summary', { hasText: 'How often to search' }).click();
    await expect(discovery.getByLabel('Search every (minutes)')).toBeVisible();
    await openChannel(page, 'Email');
    const originalSize = page.viewportSize();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(emailRoutine).toBeVisible();
      const audit = await new AxeBuilder({ page })
        .include('[role=tabpanel]')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(audit.violations).toEqual([]);
      await capturePage(page, testInfo.outputPath(`routines-${width}.png`));
    }
    if (originalSize) await page.setViewportSize(originalSize);

    const recording = await browser.newContext({
      storageState: await page.context().storageState(),
      viewport: { width: 1100, height: 760 },
      recordVideo: { dir: testInfo.outputPath('routine-recording') },
    });
    const recordedPage = await recording.newPage();
    const video = recordedPage.video();
    try {
      await recordedPage.goto(page.url());
      const recordedRoutine = recordedPage.getByRole('region', {
        name: 'Reply to email',
        exact: true,
      });
      const versionInput = recordedRoutine.locator('input[name=version]');
      await expect(versionInput).toHaveValue('1');
      await recordedRoutine.locator('summary', { hasText: 'More options' }).click();
      await recordedRoutine.getByLabel('Wait before replying (seconds)').fill('30');
      await recordedRoutine.getByRole('button', { name: 'Save changes' }).click();
      await expect(versionInput).toHaveValue('2');
      await recordedPage.reload();
      await expect(recordedRoutine.getByLabel('Wait before replying (seconds)')).toHaveValue('30');
    } finally {
      await recording.close();
    }
    await video?.saveAs(testInfo.outputPath('routine-delay.webm'));
    await page.reload();
    await expect(emailRoutine.getByLabel('Wait before replying (seconds)')).toHaveValue('30');
    await expect(emailRoutine.getByRole('radio', { name: /^Ask me first/ })).toBeChecked();
    await openWorkspaceTab(page, 'Email');

    const result = {
      error: null,
      actions: [],
      steps: [
        {
          stage: 'main',
          model: 'fixture/model',
          inputTokens: 2,
          outputTokens: 3,
          decision: {
            relevant: true,
            priority: 1,
            reason: 'Billing question',
            actions: [],
            answer: 'Open Billing to find your invoices.',
            citations: [1],
          },
        },
      ],
      knowledge: {
        status: 'allow',
        hits: [
          {
            sourceFilename: 'sarah-faq.md',
            section: 'Billing',
            content: 'Open Billing to view invoices.',
          },
        ],
      },
    };
    const input = JSON.stringify({ currentMessage: { subject, body: 'Where are my invoices?' } });
    const [run] =
      await sql`INSERT INTO simulation_runs(agent_id,configuration_id,input,actor,origin,status,result,expires_at)
      VALUES(${agentId},${version!.id},${input},'fixture','email','completed',${sql.json(result)},now()) RETURNING id`;
    await sql`INSERT INTO email_threads(id,agent_id) VALUES (${threadId},${agentId})`;
    const messageId = randomUUID();
    await sql`INSERT INTO email_messages(id,agent_id,resend_email_id,event,sender,subject,received_at,run_id,thread_id,body)
      VALUES (${messageId},${agentId},${messageId},'{}','customer@example.test',${subject},now(),${run!.id},${threadId},'<img src=x>Where are my invoices?')`;
    const intentId = randomUUID();
    await sql`INSERT INTO action_intents(
      id,agent_id,run_id,action_type,recipients,review_status,payload,idempotency_key,decision,reasons
    ) VALUES (
      ${intentId},${agentId},${run!.id},'email.send',${sql.json(['customer@example.test'])},'pending',
      ${sql.json({
        draft: 'Open Billing to find your invoices.',
        emailMessageId: messageId,
        threadId,
      })},
      ${`email.send:${messageId}`},'needs-approval',${sql.json(['An administrator must review this proposal.'])}
    )`;

    await page.goto(`/agents/${agentId}?run=${run!.id}`);
    const opened = page.locator('.run-detail[open]');
    await expect(opened.getByRole('heading', { name: 'Incoming email' })).toBeVisible();
    await expect(opened.locator('.run-input > p')).toHaveText(subject + '\nWhere are my invoices?');
    await expect(opened.locator(':scope > summary')).toBeFocused();
    await opened.getByText('Full email input').click();
    await expect(opened.getByText(input, { exact: true })).toBeVisible();

    await page.goto(url);
    await page.getByRole('link', { name: new RegExp(subject) }).click();
    await expect(page).toHaveURL(new RegExp(threadId));
    const inbox = page.getByRole('tabpanel', { name: 'Email' });
    await expect(inbox.getByText('Waiting for you', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Reply draft')).toBeVisible();
    await expect(inbox.getByText(/sarah-faq.md/)).toBeVisible();
    await expect(page.getByLabel('Your last try')).toHaveCount(0);
    await expect(
      page.getByText('<img src=x>Where are my invoices?', { exact: true }),
    ).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('button', { name: 'Approve & queue' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reject' })).toBeVisible();
    for (const mode of ['Light', 'Dark']) {
      await page.getByRole('radio', { name: mode, exact: true }).check();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390,
      );
      const audit = await new AxeBuilder({ page })
        .include('.email-inbox')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(audit.violations).toEqual([]);
    }
  } finally {
    await sql`DELETE FROM evaluation_comparisons WHERE agent_id=${agentId}`;
    await sql`DELETE FROM evaluation_cases WHERE agent_id=${agentId}`;
    await sql`DELETE FROM outbound_actions WHERE agent_id=${agentId}`;
    await sql`DELETE FROM action_intents WHERE agent_id=${agentId}`;
    await sql`DELETE FROM email_messages WHERE agent_id=${agentId}`;
    await sql`DELETE FROM email_threads WHERE agent_id=${agentId}`;
    await sql`DELETE FROM simulation_runs WHERE agent_id=${agentId}`;
    await sql`DELETE FROM agent_configurations WHERE agent_id=${agentId}`;
    await sql`DELETE FROM agents WHERE id=${agentId}`;
    await sql.end();
  }
});
