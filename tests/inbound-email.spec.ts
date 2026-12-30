import { randomUUID } from 'node:crypto';

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';

import { agentLinks } from '../apps/web/src/lib/agent-links';
import { capturePage } from './screenshot';
import {
  chooseOption,
  chooseTheme,
  closePanel,
  openAgentPlace,
  openPanel,
  openRoutine,
  openSetting,
  saveSetting,
} from './workspace-nav';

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

    const url = agentLinks.email(agentId);
    await page.goto(url);
    await expect(page).toHaveURL(/\/login/);
    await page.getByLabel(/^Email/).fill('admin@example.com');
    await page.getByLabel(/^Password/).fill('test-only-password-123456');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();

    // Email stays out of Conversations until it is set up.
    await page.goto(agentLinks.conversations(agentId));
    await expect(page.getByRole('navigation', { name: 'Agent', exact: true })).toBeVisible();
    await expect(page.getByText('No conversations yet')).toBeVisible();
    await expect(page.getByText('Where people write')).toHaveCount(0);
    await openAgentPlace(page, 'email');
    await page.getByRole('button', { name: 'Create address' }).click();
    const address = page.locator('#email .email-address');
    await expect(address).toHaveText(/@inbound\.example\.test$/);
    const assigned = await address.innerText();
    await page.getByRole('button', { name: 'Address', exact: true }).click();
    await page.getByRole('button', { name: 'Turn off email' }).click();
    // The panel stays, and offers the way back.
    await expect(page.getByRole('dialog').getByText('The address stays reserved')).toBeVisible();
    await closePanel(page);
    await page.getByRole('button', { name: 'Turn on email' }).click();
    await expect(address).toHaveText(assigned);
    await expect(page.getByText('Receiving mail')).toBeVisible();

    const emailRoutine = await openRoutine(page, 'Reply to email');
    // An address alone lets it read. Answering is a permission of its own.
    await expect(emailRoutine.getByRole('radio', { name: 'Only read' })).toBeChecked();
    await emailRoutine.getByRole('radio', { name: 'Ask me first' }).check();
    await expect
      .poll(async () => {
        const [saved] = await sql`SELECT a.enabled_tools @> '["email.send"]' AS granted,
          a.approval_tools @> '["email.send"]' AS asks FROM agents a WHERE a.id=${agentId}`;
        return saved;
      })
      .toEqual({ granted: true, asks: true });
    await openPanel(emailRoutine);
    const pace = emailRoutine.getByRole('button', { name: /^How fast it answers/ });
    await expect(pace).toContainText('After 1 minute');
    // Next adds a second history entry when a routine opens while a save still settles, so load
    // the page again before going back. The choice is still there.
    await page.reload();
    await closePanel(page);
    await expect(emailRoutine.getByRole('radio', { name: 'Ask me first' })).toBeChecked();
    // A row opens and closes from the keyboard, and the focus comes back to it.
    const row = emailRoutine.getByRole('button', { name: /^Reply to email/ });
    const panel = page.getByRole('dialog', { name: 'Reply to email' });
    await row.press('Enter');
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(row).toBeFocused();
    await row.press('Enter');
    const originalSize = page.viewportSize();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(panel).toBeVisible();
      const audit = await new AxeBuilder({ page })
        .include('[role=dialog]')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(audit.violations).toEqual([]);
      await capturePage(page, testInfo.outputPath(`routine-panel-${width}.png`));
      await closePanel(page);
      const rows = await new AxeBuilder({ page })
        .include('main')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(rows.violations).toEqual([]);
      await capturePage(page, testInfo.outputPath(`routines-${width}.png`));
      await openPanel(emailRoutine);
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
      const recordedRoutine = recordedPage.locator('[data-ability="Reply to email"]');
      const delay = await openSetting(recordedRoutine, 'How fast it answers');
      await chooseOption(delay.getByRole('combobox'), 'custom');
      await delay.getByLabel('Seconds to wait').fill('30');
      await saveSetting(delay);
      const recordedPace = recordedRoutine.getByRole('button', { name: /^How fast it answers/ });
      await expect(recordedPace).toContainText('After 30 seconds');
      await recordedPage.reload();
      await expect(recordedPace).toContainText('After 30 seconds');
    } finally {
      await recording.close();
    }
    await video?.saveAs(testInfo.outputPath('routine-delay.webm'));
    await page.reload();
    await expect(pace).toContainText('After 30 seconds');
    await closePanel(page);
    await expect(emailRoutine.getByRole('radio', { name: 'Ask me first' })).toBeChecked();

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

    await page.goto(agentLinks.run(agentId, run!.id));
    const opened = page.locator('.feed-item[open]');
    await expect(opened.getByRole('heading', { name: 'Incoming email' })).toBeVisible();
    await expect(opened.locator('.run-input > p')).toHaveText(subject + '\nWhere are my invoices?');
    await expect(opened.locator(':scope > summary')).toBeFocused();
    await opened.getByText('Full email input').click();
    await expect(opened.getByText(input, { exact: true })).toBeVisible();

    await page.goto(url);
    await page.getByRole('link', { name: new RegExp(subject) }).click();
    await expect(page).toHaveURL(new RegExp(threadId));
    const inbox = page.getByRole('region', { name: `Conversation with ${subject}` });
    await expect(inbox.getByText('Waiting for you', { exact: true })).toBeVisible();
    await expect(inbox.getByText('Open Billing to find your invoices.')).toBeVisible();
    await expect(inbox.getByRole('textbox')).toHaveCount(0);
    await inbox.getByText('Details', { exact: true }).click();
    await expect(inbox.getByText(/sarah-faq.md/)).toBeVisible();
    await expect(
      page.getByText('<img src=x>Where are my invoices?', { exact: true }),
    ).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reject' })).toBeVisible();
    for (const mode of ['Light', 'Dark']) {
      await chooseTheme(page, mode);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390,
      );
      const audit = await new AxeBuilder({ page })
        .include('.conversation')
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
