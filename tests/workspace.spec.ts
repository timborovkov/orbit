import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';

import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { capturePage } from './screenshot';
import {
  chooseOption,
  openAccessSection,
  openConfigurationSection,
  openWorkspaceTab,
} from './workspace-nav';

const sql = postgres('postgres://orbit:orbit_dev@localhost:5432/orbit_test');
test.afterAll(async () => {
  await sql.end();
});
test('template copies, independent versions, encrypted keys and durable manual run history', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await truncateWorkspaceFixtures(
    sql,
    'web_citations, web_crawls, agent_firecrawl_credentials, agent_memory_evidence_revisions, agent_memories, person_relationship_notes, person_identity_changes, person_link_rejections, person_contacts, person_identities, people, evaluation_comparisons, evaluation_cases, agent_activity_events, follow_ups, outbound_actions, source_events, discovery_cursors, email_messages, email_threads, email_mailboxes, knowledge_chunks, knowledge_documents, knowledge_library_grants, knowledge_libraries, recipient_consents, introduction_proposals, policy_decisions, action_intents, usage_counters, simulation_runs, jobs, agent_credentials, x_reply_credentials, agent_configurations, agent_skills, agent_mcp_connections, skills, mcp_connections, sessions, agents, audit, login_attempts',
  );
  await page.goto('/login');
  await page.getByLabel(/^Email/).fill('admin@example.com');
  await page.getByLabel(/^Password/).fill('test-only-password-123456');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  for (const [name, template] of [
    ['John', 'Sales and GTM'],
    ['Sarah', 'Customer Support'],
  ]) {
    await page.getByRole('button', { name: 'Create agent', exact: true }).click();
    await page.getByLabel('Template', { exact: true }).click();
    await page.getByRole('option', { name: template, exact: true }).click();
    await page.getByLabel(/^Name/).fill(name);
    await expect(page.getByLabel(/^Mission/)).not.toHaveValue('');
    await page.getByRole('button', { name: 'Create shadow agent' }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await page.waitForURL(/\/agents\//);
    await page.goto('/');
  }
  await page.getByRole('link', { name: 'John', exact: true }).click();
  await expect(page).toHaveURL(/\/agents\//);
  await openWorkspaceTab(page, 'Configuration');
  const staleTab = await page.context().newPage();

  await staleTab.goto(page.url());
  const formatting = page.getByRole('button', { name: 'Formatting options' }).first();
  await expect(formatting).toHaveAttribute('aria-expanded', 'false');
  await formatting.click();
  await page.getByRole('tab', { name: 'Preview', exact: true }).click();
  await formatting.click();
  await expect(page.getByLabel('Mission', { exact: true })).toBeEditable();
  // Browser setup sits with the other settings; Activity only watches the browser.
  await openConfigurationSection(page, 'Browser');
  await expect(page).toHaveURL(/tab=browser-settings/);
  await page.getByRole('link', { name: 'Watch it work in Activity' }).click();
  await expect(page.getByRole('heading', { name: 'Live view' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sites', exact: true })).toBeHidden();
  await page.getByRole('link', { name: 'Turn it on in Settings' }).click();
  const browsing = page.locator('.browser-setting', { hasText: 'Browsing' });
  await browsing.getByRole('button', { name: 'Turn on', exact: true }).click();
  await expect(browsing.getByRole('button', { name: 'Turn off', exact: true })).toBeVisible();
  await browsing.getByRole('button', { name: 'Turn off', exact: true }).click();
  await expect(browsing.getByRole('button', { name: 'Turn on', exact: true })).toBeVisible();
  await openConfigurationSection(page, 'Discovery');
  const polling = page.getByRole('switch', { name: 'X discovery polling' });
  const savedPolling = await polling.isChecked();
  await polling.click();
  const discard = page.getByRole('button', { name: 'Discard changes', exact: true });
  await discard.click();
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await expect(discard).toBeFocused();
  await expect(polling).toBeChecked({ checked: !savedPolling });
  await discard.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
  await expect(polling).toBeChecked({ checked: savedPolling });
  await expect(page.getByRole('button', { name: 'Save configuration' })).toBeFocused();
  const limits = page.getByText('Polling limits', { exact: true });
  await limits.click();
  const cap = page.getByLabel('Posts per poll');
  const originalCap = await cap.inputValue();
  await cap.fill('51');
  await limits.click();
  await openConfigurationSection(page, 'Identity');
  await page.getByRole('button', { name: 'Save configuration' }).click();
  await expect(cap).toBeFocused();
  await cap.fill(originalCap);
  await openConfigurationSection(page, 'Identity');
  await expect(page.getByLabel('Role', { exact: true })).toHaveValue('Sales representative');
  await page
    .getByLabel('Personality', { exact: true })
    .fill('Direct, energetic, and always concise.');
  await openWorkspaceTab(page, 'Playground');
  await openWorkspaceTab(page, 'Configuration');
  await expect(page.getByLabel('Personality', { exact: true })).toHaveValue(
    'Direct, energetic, and always concise.',
  );
  await page.getByRole('button', { name: 'Save configuration', exact: true }).click();
  await expect(page.getByText('Version 2', { exact: true })).toBeVisible();
  await staleTab.getByLabel('Personality', { exact: true }).fill('Unsaved stale edit');
  await staleTab.getByRole('button', { name: 'Save configuration', exact: true }).click();
  await expect(staleTab.locator('#configuration').getByRole('alert')).toContainText(
    'changed in another tab',
  );
  await expect(staleTab.getByLabel('Personality', { exact: true })).toHaveValue(
    'Unsaved stale edit',
  );
  await staleTab.close();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('tab', { name: 'Memory', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Playground', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByText('No messages yet')).toBeVisible();
  for (const mode of ['Light', 'Dark']) {
    await page.getByRole('radio', { name: mode, exact: true }).check();
    await capturePage(page, `test-results/agent-Playground-empty-${mode}.png`);
  }
  await page.getByRole('radio', { name: 'Light', exact: true }).check();
  await openWorkspaceTab(page, 'Access');
  await openAccessSection(page, 'Treg');
  await page.getByRole('switch', { name: 'Search for people' }).click();
  await page.getByRole('button', { name: 'Save Treg access' }).click();
  await expect(page.getByText('Treg access saved.')).toBeVisible();
  await capturePage(page, 'test-results/treg-grants-desktop.png');
  await openAccessSection(page, 'Tool availability');
  await chooseOption(page.getByLabel('Tool', { exact: true }), 'treg.people.search');
  await chooseOption(page.getByLabel('Flow', { exact: true }), 'introductions');
  await page.getByRole('button', { name: 'Add exception' }).click();
  await page.getByRole('button', { name: 'Save exceptions' }).click();
  await expect(page.getByText('Tool exceptions saved.')).toBeVisible();
  await page.reload();
  const removeException = page.getByRole('button', { name: /Remove treg.people.search/ });
  await expect(removeException).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await capturePage(page, 'test-results/tool-exceptions-mobile.png');
  await removeException.click();
  await page.getByRole('button', { name: 'Save exceptions' }).click();
  await expect(page.getByText('Tool exceptions saved.')).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAccessSection(page, 'OpenRouter');
  await expect(page.getByRole('heading', { name: 'No key available', exact: true })).toBeVisible();
  await expect(page.getByText('Not connected', { exact: true })).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await capturePage(page, `test-results/access-none-Light-${width}.png`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByLabel('Agent API key', { exact: true }).fill('test-only-secret-never-use');
  await page.getByRole('button', { name: 'Save agent key', exact: true }).click();
  await expect(page.getByText('Credential saved encrypted.', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Agent API key', { exact: true })).toHaveValue('');
  await expect(
    page.getByRole('heading', { name: "Using this agent's key", exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Agent key', { exact: true })).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await capturePage(page, `test-results/access-agent-Light-${width}.png`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const [john] =
    await sql`SELECT a.id,c.encrypted_key FROM agents a JOIN agent_credentials c ON c.agent_id=a.id WHERE a.name='John'`;
  expect(john.encrypted_key).not.toContain('test-only-secret');
  await page.getByRole('button', { name: 'Remove agent key', exact: true }).click();
  await expect(page.getByText('Credential removed.', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No key available', exact: true })).toBeVisible();
  await openWorkspaceTab(page, 'Playground');
  const input = 'Can you help me with product setup and choosing a plan?';
  const version2 = (
    await sql`SELECT id FROM agent_configurations WHERE agent_id=${john.id} AND version=2`
  )[0].id;
  const versionPicker = page.getByRole('combobox', { name: 'Configuration version', exact: true });
  await expect(versionPicker).toContainText('Version 2 · John');
  expect(version2).toBeTruthy();
  await versionPicker.click();
  await page.getByRole('option', { name: 'Version 1 · John', exact: true }).click();
  await openWorkspaceTab(page, 'Playground');
  await page.getByLabel(/^Post or question/).fill(input);
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(
    page
      .locator('.playground-conversation')
      .getByText('No OpenRouter credential available.', { exact: false }),
  ).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Simulation queued. Watching for results…')).toBeHidden();
  await expect(versionPicker).toContainText('Version 1 · John');
  const transcript = page.locator('#simulation').getByRole('log');
  await page.setViewportSize({ width: 1080, height: 1600 });
  const originalHeight = await transcript.evaluate((element) => element.clientHeight);
  await page.setViewportSize({ width: 1080, height: 1920 });
  await expect
    .poll(() => transcript.evaluate((element) => element.clientHeight))
    .toBe(originalHeight + 320);
  await expect(page.getByLabel(/^Post or question/)).toBeInViewport({ ratio: 1 });
  await capturePage(page, 'test-results/agent-Playground-portrait.png');
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWorkspaceTab(page, /^History/);
  const runSummary = page.locator('#history .run-detail > summary').filter({ hasText: input });
  await expect(runSummary.getByText('failed', { exact: true })).toBeVisible({ timeout: 30000 });
  await runSummary.click();
  await expect(
    page.locator('#history').getByText('No OpenRouter credential available.', { exact: false }),
  ).toBeVisible();
  await page.reload();
  await openWorkspaceTab(page, /^History/);
  await runSummary.click();
  await expect(
    page.locator('#history .run-content').getByText(input, { exact: true }),
  ).toBeVisible();
  await openWorkspaceTab(page, 'Configuration');
  await openConfigurationSection(page, 'Models');
  const models = page.locator('[data-config-section="models"]');
  const evaluator = models
    .locator('details.model-profile-row')
    .filter({ has: page.getByText('Incoming evaluator', { exact: true }) });
  const main = models
    .locator('details.model-profile-row')
    .filter({ has: page.getByText('Main', { exact: true }) });
  await expect(models.locator('details.model-profile-row')).toHaveCount(3);
  await evaluator.locator(':scope > summary').press('Enter');
  await main.locator(':scope > summary').press('Enter');
  await expect(evaluator.getByLabel('Model ID', { exact: true })).toHaveValue(
    'deepseek/deepseek-v4.1-flash-1017',
  );
  await expect(main.getByLabel('Model ID', { exact: true })).toHaveValue(
    'deepseek/deepseek-v4.1-flash-1017',
  );

  await page.setViewportSize({ width: 390, height: 900 });
  const addOverride = models.getByRole('button', { name: 'Add override' });
  await addOverride.press('Enter');
  await expect(addOverride).toHaveAttribute('aria-expanded', 'true');
  await chooseOption(models.getByRole('combobox', { name: 'Channel', exact: true }), 'x_dm');
  await models.getByRole('combobox', { name: 'Stage', exact: true }).click();
  await expect(page.getByRole('option')).toHaveText(['Choose stage', 'Main']);
  await page.keyboard.press('Escape');
  await chooseOption(models.getByRole('combobox', { name: 'Channel', exact: true }), 'email');
  await chooseOption(models.getByRole('combobox', { name: 'Stage', exact: true }), 'main');
  await models.getByRole('button', { name: 'Add', exact: true }).press('Enter');
  const emailMain = models
    .locator('details.model-profile-row')
    .filter({ has: page.getByText('Email · Main', { exact: true }) });
  await expect(emailMain.locator(':scope > summary')).toBeFocused();
  await emailMain.getByLabel('Total output cap (tokens)').fill('8000');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(
    (await new AxeBuilder({ page }).include('[data-config-section="models"]').analyze()).violations,
  ).toEqual([]);
  await openConfigurationSection(page, 'Identity');
  await openConfigurationSection(page, 'Models');
  await expect(emailMain.getByLabel('Total output cap (tokens)')).toHaveValue('8000');
  await page.getByRole('button', { name: 'Save configuration', exact: true }).click();
  await expect(page.getByText('Version 3', { exact: true })).toBeVisible();
  await page.reload();
  await expect(emailMain.locator(':scope > summary')).toContainText('8,000 tokens');
  await emailMain.locator(':scope > summary').click();
  await emailMain.getByRole('button', { name: /^Remove override/ }).click();
  await expect(models.locator('details.model-profile-row')).toHaveCount(3);
  await page.getByRole('button', { name: 'Save configuration', exact: true }).click();
  await expect(page.getByText('Version 4', { exact: true })).toBeVisible();
  await openConfigurationSection(page, 'Identity');
  for (const mode of ['Light', 'Dark']) {
    await page.getByRole('radio', { name: mode, exact: true }).check();
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 1000 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      expect(
        (
          await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
            .analyze()
        ).violations,
      ).toEqual([]);
      if ([1440, 390].includes(width)) {
        await capturePage(page, `test-results/agent-${mode}-${width}.png`);
        for (const section of ['Behaviour', 'Models']) {
          await openConfigurationSection(page, section);
          await capturePage(page, `test-results/agent-${section}-${mode}-${width}.png`);
        }
        await openConfigurationSection(page, 'Identity');
        for (const tab of ['Playground', 'History', 'Access']) {
          await openWorkspaceTab(page, new RegExp('^' + tab));
          if (tab === 'Access') {
            await openAccessSection(page, 'OpenRouter');
          }
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
          expect(
            (
              await new AxeBuilder({ page })
                .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
                .analyze()
            ).violations,
          ).toEqual([]);
          await capturePage(page, `test-results/agent-${tab}-${mode}-${width}.png`);
        }
        await openWorkspaceTab(page, 'Configuration');
      }
    }
  }
  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Agents', exact: true })
    .click();
  await page.getByRole('link', { name: 'Sarah', exact: true }).click();
  await expect(page.getByLabel('Role', { exact: true })).toHaveValue('Customer support specialist');
  await expect(page.getByLabel('Personality', { exact: true })).toHaveValue(
    'Patient, empathetic and precise.',
  );
  await openWorkspaceTab(page, 'Playground');
  await page.getByLabel(/^Post or question/).fill(input);
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(
    page
      .locator('.playground-conversation')
      .getByText('No OpenRouter credential available.', { exact: false }),
  ).toBeVisible({ timeout: 15000 });
  const versions =
    await sql`SELECT a.name,c.version,c.config FROM agents a JOIN agent_configurations c ON c.agent_id=a.id ORDER BY a.name,c.version`;
  expect(versions.map((v) => `${v.name}:${v.version}`)).toEqual([
    'John:1',
    'John:2',
    'John:3',
    'John:4',
    'Sarah:1',
  ]);
  await expect
    .poll(async () => {
      const rows =
        await sql`SELECT r.input,r.status,c.version FROM simulation_runs r JOIN agent_configurations c ON c.id=r.configuration_id`;
      return rows.length === 2 && rows.every((r) => r.input === input && r.status === 'failed');
    })
    .toBe(true);
  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Agents', exact: true })
    .click();
  await page.getByRole('button', { name: 'Workspace navigation' }).click();
  await page.getByRole('menuitem', { name: 'Templates', exact: true }).click();
  const support = page
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: 'Customer Support' }) });
  const templateSummary = support.locator(':scope > summary');
  await templateSummary.click();
  const [originalTemplate] = await sql`SELECT revision FROM templates WHERE id='support'`;
  const original = await support.getByLabel('Personality', { exact: true }).inputValue();
  for (const mode of ['Light', 'Dark']) {
    await page.getByRole('radio', { name: mode, exact: true }).check();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
      expect(
        (
          await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
            .analyze()
        ).violations,
      ).toEqual([]);
      await capturePage(page, `test-results/templates-${mode}-${width}.png`);
    }
  }

  try {
    await support.getByLabel('Personality', { exact: true }).fill('New template voice');
    await support.getByRole('button', { name: 'Save template defaults' }).click();
    await expect(templateSummary).toContainText(`Revision ${originalTemplate.revision + 1}`);
    const [sarah] =
      await sql`SELECT c.config FROM agent_configurations c JOIN agents a ON a.id=c.agent_id WHERE a.name='Sarah'`;
    expect(sarah.config.personality).toBe(original);
  } finally {
    await sql`UPDATE templates SET config=jsonb_set(config,'{personality}',to_jsonb(${original}::text)),revision=${originalTemplate.revision} WHERE id='support'`;
  }
});
