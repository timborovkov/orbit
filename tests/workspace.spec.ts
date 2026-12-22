import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';

import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { capturePage } from './screenshot';
import {
  chooseOption,
  openAccessSection,
  openChannel,
  openRoutine,
  openSetting,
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
    await page.getByRole('radio', { name: template, exact: true }).check();
    await page.getByLabel(/^Name/).fill(name);
    await expect(page.getByLabel(/^Mission/)).not.toHaveValue('');
    await page.getByRole('button', { name: 'Create agent', exact: true }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await page.waitForURL(/\/agents\//);
    await page.goto('/');
  }
  await page.getByRole('link', { name: 'John', exact: true }).click();
  await expect(page).toHaveURL(/\/agents\//);
  await openWorkspaceTab(page, 'Brief');
  const staleTab = await page.context().newPage();

  await staleTab.goto(page.url());
  const formatting = page.getByRole('button', { name: 'Formatting options' }).first();
  await expect(formatting).toHaveAttribute('aria-expanded', 'false');
  await formatting.click();
  await page.getByRole('tab', { name: 'Preview', exact: true }).click();
  await formatting.click();
  await expect(page.getByLabel('Mission', { exact: true })).toBeEditable();
  // Browser setup sits with the other channels; Activity only watches the browser.
  await openChannel(page, 'Browser');
  await expect(page).toHaveURL(/tab=browser-settings/);
  await page.getByRole('link', { name: 'Watch it work in Activity' }).click();
  await expect(page.getByRole('heading', { name: 'Live view' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sites', exact: true })).toBeHidden();
  await page.getByRole('link', { name: 'Turn it on in Channels' }).click();
  const browsing = page.getByRole('switch', { name: 'Use a browser' });
  await browsing.click();
  await expect(browsing).toBeChecked();
  await expect(browsing).toBeEnabled();
  await browsing.click();
  await expect(browsing).not.toBeChecked();
  const mentions = await openRoutine(page, 'Reply to mentions and comments');
  const pace = await openSetting(mentions, 'How fast it answers');
  await chooseOption(pace.getByRole('combobox'), 'custom');
  const cap = pace.getByLabel('Seconds to wait');
  await cap.fill('86401');
  await pace.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(cap).toBeFocused();
  await pace.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(pace).toBeHidden();
  // Working alone is confirmed first, and backing out changes nothing.
  const discovery = await openRoutine(page, 'Find conversations to join');
  await discovery.getByRole('radio', { name: 'By itself' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(discovery.getByRole('radio', { name: 'By itself' })).not.toBeChecked();
  await openWorkspaceTab(page, 'Brief');
  const personality = page.getByLabel('Personality', { exact: true });
  const savedPersonality = await personality.inputValue();
  await personality.fill('Not kept.');
  const discard = page.getByRole('button', { name: 'Discard changes', exact: true });
  await discard.click();
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await expect(discard).toBeFocused();
  await expect(personality).toHaveValue('Not kept.');
  await discard.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard changes' }).click();
  await expect(personality).toHaveValue(savedPersonality);
  await expect(page.getByRole('button', { name: 'Save brief', exact: true })).toBeFocused();
  await openWorkspaceTab(page, 'Brief');
  await expect(page.getByLabel('Role', { exact: true })).toHaveValue('Sales representative');
  await page
    .getByLabel('Personality', { exact: true })
    .fill('Direct, energetic, and always concise.');
  await openWorkspaceTab(page, 'Try it out');
  await openWorkspaceTab(page, 'Brief');
  await expect(page.getByLabel('Personality', { exact: true })).toHaveValue(
    'Direct, energetic, and always concise.',
  );
  await page.getByRole('button', { name: 'Save brief', exact: true }).click();
  await expect(page.getByText('Version 2', { exact: true })).toBeVisible();
  await staleTab.getByLabel('Personality', { exact: true }).fill('Unsaved stale edit');
  await staleTab.getByRole('button', { name: 'Save brief', exact: true }).click();
  await expect(staleTab.locator('.agent-brief').getByRole('alert')).toContainText(
    'changed in another tab',
  );
  await expect(staleTab.getByLabel('Personality', { exact: true })).toHaveValue(
    'Unsaved stale edit',
  );
  await staleTab.close();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('tab', { name: 'Knowledge', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Settings', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await openWorkspaceTab(page, 'Try it out');
  await expect(page.getByRole('heading', { name: 'What might someone ask?' })).toBeVisible();
  for (const mode of ['Light', 'Dark']) {
    await page.getByRole('radio', { name: mode, exact: true }).check();
    await capturePage(page, `test-results/agent-Playground-empty-${mode}.png`);
  }
  await page.getByRole('radio', { name: 'Light', exact: true }).check();
  await openWorkspaceTab(page, 'Settings');
  await openAccessSection(page, 'Company and people data');
  await page.getByRole('switch', { name: 'Search for people' }).click();
  await page.getByRole('button', { name: 'Save lookups' }).click();
  await expect(page.getByText('Lookups saved.')).toBeVisible();
  await capturePage(page, 'test-results/treg-grants-desktop.png');
  await openAccessSection(page, 'Blocked tools');
  await chooseOption(page.getByLabel('Tool', { exact: true }), 'treg.people.search');
  await chooseOption(page.getByLabel('While doing', { exact: true }), 'introductions');
  await page.getByRole('button', { name: 'Block it there' }).click();
  await page.getByRole('button', { name: 'Save blocked tools' }).click();
  await expect(page.getByText('Blocked tools saved.')).toBeVisible();
  await page.reload();
  const removeException = page.getByRole('button', { name: /^Unblock Search for people/ });
  await expect(removeException).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await capturePage(page, 'test-results/tool-exceptions-mobile.png');
  await removeException.click();
  await page.getByRole('button', { name: 'Save blocked tools' }).click();
  await expect(page.getByText('Blocked tools saved.')).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAccessSection(page, 'AI model');
  await expect(page.getByRole('heading', { name: 'Not connected', exact: true })).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await capturePage(page, `test-results/access-none-Light-${width}.png`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByLabel('OpenRouter API key', { exact: true }).fill('test-only-secret-never-use');
  await page.getByRole('button', { name: 'Save key', exact: true }).click();
  await expect(page.getByText('Key saved.', { exact: true })).toBeVisible();
  await expect(page.getByLabel('OpenRouter API key', { exact: true })).toHaveValue('');
  await expect(
    page.getByRole('heading', { name: 'Connected with its own key', exact: true }),
  ).toBeVisible();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await capturePage(page, `test-results/access-agent-Light-${width}.png`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const [john] =
    await sql`SELECT a.id,c.encrypted_key FROM agents a JOIN agent_credentials c ON c.agent_id=a.id WHERE a.name='John'`;
  expect(john.encrypted_key).not.toContain('test-only-secret');
  await page.getByRole('button', { name: 'Remove key', exact: true }).click();
  await expect(page.getByText('Key removed.', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Not connected', exact: true })).toBeVisible();
  await openWorkspaceTab(page, 'Try it out');
  const input = 'Can you help me with product setup and choosing a plan?';
  const version2 = (
    await sql`SELECT id FROM agent_configurations WHERE agent_id=${john.id} AND version=2`
  )[0].id;
  const versionPicker = page.getByRole('combobox', { name: 'Which brief to try', exact: true });
  await page.locator('.playground-options > summary').click();
  await expect(versionPicker).toContainText('Version 2 · John');
  expect(version2).toBeTruthy();
  await versionPicker.click();
  await page.getByRole('option', { name: 'Version 1 · John', exact: true }).click();
  await openWorkspaceTab(page, 'Try it out');
  await page.getByLabel(/^Message or post/).fill(input);
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(
    page
      .locator('.playground-conversation')
      .getByText('No OpenRouter credential available.', { exact: false }),
  ).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Working on it…')).toBeHidden();
  await expect(page.getByText('Brief version 1', { exact: false })).toBeVisible();
  const transcript = page.locator('#simulation').getByRole('log');
  await page.setViewportSize({ width: 1080, height: 1600 });
  const originalHeight = await transcript.evaluate((element) => element.clientHeight);
  await page.setViewportSize({ width: 1080, height: 1920 });
  await expect
    .poll(() => transcript.evaluate((element) => element.clientHeight))
    .toBe(originalHeight + 320);
  await expect(page.getByLabel(/^Message or post/)).toBeInViewport({ ratio: 1 });
  await capturePage(page, 'test-results/agent-Playground-portrait.png');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await openWorkspaceTab(page, 'Try it out');
  await page.getByText('Earlier tries', { exact: true }).click();
  await page.getByRole('button', { name: /^Can you help me with product setup/ }).click();
  await expect(transcript.getByText(input, { exact: true })).toBeVisible();
  await expect(
    transcript.getByText('No OpenRouter credential available.', { exact: false }),
  ).toBeVisible();
  await openWorkspaceTab(page, 'Settings');
  await openAccessSection(page, 'AI model');
  const models = page.getByRole('region', { name: 'Which model it uses', exact: true });
  const evaluator = models
    .locator('details.model-profile-row')
    .filter({ has: page.getByText('Screening', { exact: true }) });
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
  expect((await new AxeBuilder({ page }).include('.model-editor').analyze()).violations).toEqual(
    [],
  );
  await openAccessSection(page, 'Spending limits');
  await openAccessSection(page, 'AI model');
  await expect(emailMain.getByLabel('Total output cap (tokens)')).toHaveValue('8000');
  await page.getByRole('button', { name: 'Save models', exact: true }).click();
  await expect(page.getByText('Version 3', { exact: true })).toBeVisible();
  await page.reload();
  await expect(emailMain.locator(':scope > summary')).toContainText('8,000 tokens');
  await emailMain.locator(':scope > summary').click();
  await emailMain.getByRole('button', { name: /^Remove override/ }).click();
  await expect(models.locator('details.model-profile-row')).toHaveCount(3);
  await page.getByRole('button', { name: 'Save models', exact: true }).click();
  await expect(page.getByText('Version 4', { exact: true })).toBeVisible();
  await openWorkspaceTab(page, 'Brief');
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
        for (const channel of ['Email', 'X', 'Browser'] as const) {
          await openChannel(page, channel);
          await capturePage(page, `test-results/agent-${channel}-${mode}-${width}.png`);
        }
        for (const tab of ['Routines', 'Try it out', 'History', 'Settings']) {
          await openWorkspaceTab(page, tab);
          if (tab === 'Settings') {
            await openAccessSection(page, 'AI model');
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
        await openWorkspaceTab(page, 'Brief');
      }
    }
  }
  await page.goto('/agents');
  await page.getByRole('link', { name: 'Sarah', exact: true }).click();
  await openWorkspaceTab(page, 'Brief');
  await expect(page.getByLabel('Role', { exact: true })).toHaveValue('Customer support specialist');
  await expect(page.getByLabel('Personality', { exact: true })).toHaveValue(
    'Patient, empathetic and precise.',
  );
  await openWorkspaceTab(page, 'Try it out');
  await page.getByLabel(/^Message or post/).fill(input);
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
      const rows = await sql`SELECT i.body,s.status,c.version FROM agent_sessions s
        JOIN session_inbox i ON i.session_id=s.id
        JOIN agent_configurations c ON c.id=s.configuration_id WHERE s.kind='playground'`;
      return (
        rows.length === 2 &&
        rows.every((r) => r.body === input && r.status === 'failed' && r.version === 1)
      );
    })
    .toBe(true);
  await page.goto('/agents');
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
