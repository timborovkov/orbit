import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';

import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { capturePage } from './screenshot';
import {
  chooseOption,
  chooseTheme,
  editText,
  openAgentPlace,
  openNewAgent,
  openRoutine,
  openSetting,
  saveSetting,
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
    'web_citations, web_crawls, agent_firecrawl_credentials, agent_memory_evidence_revisions, agent_memories, person_relationship_notes, person_identity_changes, person_link_rejections, person_contacts, person_identities, people, evaluation_comparisons, evaluation_cases, agent_activity_events, follow_ups, outbound_actions, source_events, email_messages, email_threads, email_mailboxes, knowledge_chunks, knowledge_documents, knowledge_library_grants, knowledge_libraries, recipient_consents, introduction_proposals, policy_decisions, action_intents, usage_counters, simulation_runs, jobs, agent_credentials, x_reply_credentials, agent_configurations, agent_skills, agent_mcp_connections, skills, mcp_connections, sessions, agents, audit, login_attempts',
  );
  await page.goto('/login');
  await page.getByLabel(/^Email/).fill('admin@example.com');
  await page.getByLabel(/^Password/).fill('test-only-password-123456');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  for (const [name, template] of [
    ['John', 'Sales and GTM'],
    ['Sarah', 'Customer Support'],
  ]) {
    await openNewAgent(page);
    await page.getByRole('radio', { name: template, exact: true }).check();
    await page.getByLabel(/^Name/).fill(name);
    await expect(page.getByLabel('What should it do?')).not.toHaveValue('');
    await page.getByRole('button', { name: 'Create agent', exact: true }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await page.waitForURL(/\/agents\//);
    await page.goto('/');
  }
  await page.getByRole('link', { name: 'John', exact: true }).click();
  await expect(page).toHaveURL(/\/agents\//);
  await openAgentPlace(page, 'brief');
  const staleTab = await page.context().newPage();

  await staleTab.goto(page.url());
  // A page behind another tab draws about one frame a second, and every click waits for frames.
  await page.bringToFront();
  // It is read first: nothing can be typed into until one text is opened.
  await expect(page.getByRole('textbox', { name: 'Mission', exact: true })).toHaveCount(0);
  const mission = await editText(page, 'Mission');
  const formatting = page.getByRole('button', { name: 'Formatting options' });
  await expect(formatting).toHaveAttribute('aria-expanded', 'false');
  await formatting.click();
  await page.getByRole('tab', { name: 'Preview', exact: true }).click();
  await formatting.click();
  await expect(mission).toBeEditable();
  // Nothing was changed, so nothing is asked.
  await page.keyboard.press('Escape');
  await expect(mission).toHaveCount(0);
  // Browser setup sits with the other channels; Activity only watches the browser.
  await openAgentPlace(page, 'browser');
  await expect(page).toHaveURL(/\/abilities#browser$/);
  await page.getByRole('button', { name: 'Set up Browser' }).click();
  await page.getByRole('link', { name: 'Watch it work in Activity' }).click();
  await expect(page.getByRole('heading', { name: 'What it did there' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sites', exact: true })).toBeHidden();
  await page.getByRole('link', { name: 'Turn it on in Abilities' }).click();
  const browsing = page.getByRole('switch', { name: 'Use a browser' });
  // A place that was never used is one line until it is wanted.
  await expect(browsing).toHaveCount(0);
  await page.getByRole('button', { name: 'Set up Browser' }).click();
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
  await page.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(pace).toBeHidden();
  // Working alone is confirmed first, and backing out changes nothing.
  const discovery = await openRoutine(page, 'Find conversations to join');
  await discovery.getByRole('radio', { name: 'By itself' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(discovery.getByRole('radio', { name: 'By itself' })).not.toBeChecked();
  await openAgentPlace(page, 'brief');
  const voice = page.getByRole('region', { name: 'Voice', exact: true });
  const savedVoice = await voice.locator('.written-text').innerText();
  let personality = await editText(page, 'Voice');
  await personality.fill('Not kept.');
  const question = page.getByRole('alertdialog');
  const cancel = voice.getByRole('button', { name: 'Cancel', exact: true });
  await cancel.click();
  await question.getByRole('button', { name: 'Keep editing' }).click();
  await expect(personality).toHaveValue('Not kept.');
  await personality.press('Escape');
  await question.getByRole('button', { name: 'Keep editing' }).click();
  // Leaving by a link asks too, instead of losing the text.
  const settingsLink = page
    .getByRole('navigation', { name: 'Agent', exact: true })
    .getByRole('link', { name: 'Settings', exact: true });
  await settingsLink.click();
  await question.getByRole('button', { name: 'Keep editing' }).click();
  await expect(page).toHaveURL(/\/brief$/);
  await expect(personality).toHaveValue('Not kept.');
  await settingsLink.click();
  await question.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await openAgentPlace(page, 'brief');
  await expect(voice).toContainText(savedVoice);
  await expect(page.getByRole('button', { name: /^Who it is/ })).toContainText(
    'Sales representative',
  );
  const stale = await editText(staleTab, 'Voice');
  personality = await editText(page, 'Voice');
  await personality.fill('Direct, energetic, and always concise.');
  await voice.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(personality).toHaveCount(0);
  await expect(voice).toContainText('Direct, energetic, and always concise.');
  await stale.fill('Unsaved stale edit');
  await staleTab.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(staleTab.locator('.written-sections').getByRole('alert')).toContainText(
    'changed in another tab',
  );
  await expect(stale).toHaveValue('Unsaved stale edit');
  await staleTab.close();
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAgentPlace(page, 'try it out');
  await expect(page.getByRole('heading', { name: /^What might someone ask/ })).toBeVisible();
  for (const mode of ['Light', 'Dark']) {
    await chooseTheme(page, mode);
    await capturePage(page, `test-results/agent-Playground-empty-${mode}.png`);
  }
  await chooseTheme(page, 'Light');
  await openAgentPlace(page, 'lookups');
  await page.getByRole('button', { name: 'Set up Paid lookups' }).click();
  await page.getByRole('switch', { name: 'Search for people' }).click();
  await expect(page.getByRole('switch', { name: 'Search for people' })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Search for people' })).toBeEnabled();
  await capturePage(page, 'test-results/treg-grants-desktop.png');
  await page.reload();
  await openAgentPlace(page, 'lookups');
  await expect(page.getByRole('switch', { name: 'Search for people' })).toBeChecked();
  // One lookup was switched on, and only that one.
  await expect(page.locator('#lookups').getByRole('switch', { checked: true })).toHaveCount(1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAgentPlace(page, 'settings');
  const modelRow = page.getByRole('button', { name: /^AI model and key/ });
  await expect(modelRow).toContainText('No key yet, so it cannot work');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await capturePage(page, `test-results/access-none-Light-${width}.png`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const settings = page.getByRole('main');
  const connect = await openSetting(settings, 'AI model and key');
  await connect.getByLabel('OpenRouter key', { exact: true }).fill('test-only-secret-never-use');
  await saveSetting(connect);
  await expect(page.getByText('Key saved.', { exact: true })).toBeVisible();
  await expect(modelRow).toContainText('with its own key');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await capturePage(page, `test-results/access-agent-Light-${width}.png`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const [john] =
    await sql`SELECT a.id,c.encrypted_key FROM agents a JOIN agent_credentials c ON c.agent_id=a.id WHERE a.name='John'`;
  expect(john.encrypted_key).not.toContain('test-only-secret');
  const connected = await openSetting(settings, 'AI model and key');
  await expect(connected.getByLabel('OpenRouter key', { exact: true })).toHaveValue('');
  await connected.getByRole('button', { name: 'Remove its key', exact: true }).click();
  await page.getByRole('button', { name: 'Remove key', exact: true }).click();
  await expect(page.getByText('Key removed', { exact: true })).toBeVisible();
  await connected.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(modelRow).toContainText('No key yet, so it cannot work');
  // Saving a key alone does not make a version.
  expect(await sql`SELECT 1 FROM agent_configurations WHERE agent_id=${john.id}`).toHaveLength(2);
  await openAgentPlace(page, 'try it out');
  const input = 'Can you help me with product setup and choosing a plan?';
  const version2 = (
    await sql`SELECT id FROM agent_configurations WHERE agent_id=${john.id} AND version=2`
  )[0].id;
  const versionPicker = page.getByRole('combobox', { name: 'Which brief to try', exact: true });
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await expect(versionPicker).toContainText('Version 2 · John');
  expect(version2).toBeTruthy();
  await versionPicker.click();
  await page.getByRole('option', { name: 'Version 1 · John', exact: true }).click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByLabel(/^Message or post/).fill(input);
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(
    page.getByRole('log').getByText('No OpenRouter credential available.', { exact: false }),
  ).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Working on it…')).toBeHidden();
  await page.getByRole('button', { name: 'More about this try' }).click();
  await page.getByRole('menuitem', { name: 'Plan and notes' }).click();
  await expect(page.getByText('Version 1 of the brief.', { exact: false })).toBeVisible();
  await page.keyboard.press('Escape');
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
  await openAgentPlace(page, 'try it out');
  await page.getByText('Earlier tries', { exact: true }).click();
  await page.getByRole('button', { name: /^Can you help me with product setup/ }).click();
  await expect(transcript.getByText(input, { exact: true })).toBeVisible();
  await expect(
    transcript.getByText('No OpenRouter credential available.', { exact: false }),
  ).toBeVisible();
  await openAgentPlace(page, 'settings');
  let models = await openSetting(settings, 'AI model and key');
  const usage = (use: string) => models.locator(`[data-model-row="${use}"]`);
  const chosen = 'deepseek/deepseek-v4.1-flash-1017';
  await expect(models.getByLabel('Model', { exact: true }).first()).toHaveValue(chosen);
  await expect(usage('reading')).toBeHidden();
  await models.locator('summary', { hasText: 'More options' }).press('Enter');
  await expect(usage('reading').getByLabel('Model', { exact: true })).toHaveValue(chosen);

  await page.setViewportSize({ width: 390, height: 900 });
  await expect(usage('browser').getByLabel('Model', { exact: true })).toHaveCount(0);
  await usage('browser').getByRole('button', { name: 'Choose another model' }).press('Enter');
  await usage('browser').getByLabel('Longest answer, in tokens').fill('8000');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).include('.model-editor').analyze()).violations).toEqual(
    [],
  );
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await expect(usage('browser').getByLabel('Longest answer, in tokens')).toHaveValue('8000');
  await saveSetting(models);
  await page.reload();
  models = await openSetting(settings, 'AI model and key');
  await models.locator('summary', { hasText: 'More options' }).click();
  await expect(usage('browser').getByLabel('Longest answer, in tokens')).toHaveValue('8000');
  await usage('browser')
    .getByRole('button', { name: 'Use the same model as its own work' })
    .click();
  await saveSetting(models);
  await page.setViewportSize({ width: 1440, height: 900 });
  // A new spending limit leaves every limit that is folded away as it was.
  const limits = async () =>
    (await sql`SELECT budgets FROM agents WHERE id=${john.id}`)[0].budgets as object;
  const before = await limits();
  const spending = await openSetting(settings, 'Spending limits');
  await spending.getByLabel('A day, in dollars').fill('7.5');
  await saveSetting(spending);
  await expect(page.getByRole('button', { name: /^Spending limits/ })).toContainText('of $7.50');
  expect(await limits()).toEqual({ ...before, dailySpendCents: 750 });
  // An earlier version can be used again, and the newest after that.
  await page.getByRole('link', { name: /^Versions/ }).click();
  await expect(page.getByRole('link', { name: /Changed AI model/ })).toHaveCount(2);
  await page.getByRole('link', { name: /Changed voice/ }).click();
  await expect(page.getByRole('region', { name: 'Voice', exact: true })).toContainText(
    'Direct, energetic, and always concise.',
  );
  await page.getByRole('button', { name: 'Go back to this version' }).click();
  await page.getByRole('button', { name: 'Go back', exact: true }).click();
  await expect(page.getByText('in use')).toBeVisible();
  const held = async () =>
    (
      await sql`SELECT c.version FROM agents a LEFT JOIN agent_configurations c ON c.id=a.pinned_configuration_id WHERE a.id=${john.id}`
    )[0].version;
  await expect.poll(held).toBe(2);
  await page.getByRole('link', { name: 'Versions', exact: true }).click();
  await page.getByRole('link', { name: /newest, not in use/ }).click();
  await page.getByRole('button', { name: 'Use the newest version' }).click();
  await page.getByRole('button', { name: 'Use it', exact: true }).click();
  await expect.poll(held).toBeNull();
  await expect(page.getByRole('button', { name: 'Use the newest version' })).toHaveCount(0);
  await page.getByRole('link', { name: 'John', exact: true }).first().click();
  await openAgentPlace(page, 'brief');
  for (const mode of ['Light', 'Dark']) {
    await chooseTheme(page, mode);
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
        for (const tab of ['abilities', 'try it out', 'history', 'settings'] as const) {
          await openAgentPlace(page, tab);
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
        await openAgentPlace(page, 'brief');
      }
    }
  }
  await page.goto('/agents');
  await page.getByRole('link', { name: 'Sarah', exact: true }).click();
  await openAgentPlace(page, 'brief');
  await expect(page.getByRole('button', { name: /^Who it is/ })).toContainText(
    'Customer support specialist',
  );
  await expect(page.getByRole('region', { name: 'Voice', exact: true })).toContainText(
    'Patient, empathetic and precise.',
  );
  await openAgentPlace(page, 'try it out');
  await page.getByLabel(/^Message or post/).fill(input);
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(
    page.getByRole('log').getByText('No OpenRouter credential available.', { exact: false }),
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
  await page.goto('/settings');
  await page.getByRole('link', { name: /^Agent templates/ }).click();
  await page.getByRole('link', { name: /^Customer Support/ }).click();
  const templateVoice = page.getByRole('region', { name: 'Voice', exact: true });
  const [originalTemplate] = await sql`SELECT revision,config FROM templates WHERE id='support'`;
  const original = await templateVoice.locator('.written-text').innerText();
  for (const mode of ['Light', 'Dark']) {
    await chooseTheme(page, mode);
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
    await (await editText(page, 'Voice')).fill('New template voice');
    await templateVoice.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(templateVoice.locator('.written-text')).toHaveText('New template voice');
    // Only this one part changed.
    const [template] = await sql`SELECT revision,config FROM templates WHERE id='support'`;
    expect(template).toMatchObject({
      revision: originalTemplate.revision + 1,
      config: { ...originalTemplate.config, personality: 'New template voice' },
    });
    const [sarah] =
      await sql`SELECT c.config FROM agent_configurations c JOIN agents a ON a.id=c.agent_id WHERE a.name='Sarah'`;
    expect(sarah.config.personality).toBe(original);
  } finally {
    await sql`UPDATE templates SET config=jsonb_set(config,'{personality}',to_jsonb(${original}::text)),revision=${originalTemplate.revision} WHERE id='support'`;
  }
});
