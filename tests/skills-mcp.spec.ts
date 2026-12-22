import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { expect, type Page, test } from '@playwright/test';
import postgres from 'postgres';

import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { mcpFixtureAuthorization, startMcpFixture } from './fixtures/mcp-server';
import { chooseTheme, openAgentPlace, openNewAgent } from './workspace-nav';

const databaseUrl = 'postgres://orbit:orbit_dev@localhost:5432/orbit_test';
const sql = postgres(databaseUrl);
const email = 'admin@example.com';
const password = 'test-only-password-123456';

async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Password/).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
}

async function setTheme(page: Page, mode: 'light' | 'dark') {
  await chooseTheme(page, mode === 'dark' ? 'Dark' : 'Light');
  await page.emulateMedia({ colorScheme: mode });
}

async function shot(page: Page, name: string, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await page.evaluate(() => scrollTo(0, 0));
  await page.screenshot({ path: `test-results/${name}.png`, fullPage: true });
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

test('saved Skills and authenticated MCP grants reach the agent and show in its try', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const fixture = await startMcpFixture();
  try {
    await signIn(page);
    await page.goto('/skills');
    await page.getByRole('button', { name: 'Add skill', exact: true }).click();
    await page.getByLabel('Name', { exact: true }).fill('Release check');
    await page.getByLabel('When to use it').fill('Check the release fixture.');
    await page.getByLabel('What to do').fill('# Release check\nVerify both connections.');
    await page.getByRole('button', { name: 'Create skill', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    await page.goto('/mcp');
    for (const transport of ['http', 'sse'] as const) {
      const panel = page.getByRole('dialog', { name: 'Add connected tools' });
      await page.getByRole('button', { name: 'Add connected tools', exact: true }).click();
      await panel.getByLabel('Name', { exact: true }).fill(`${transport} fixture`);
      await panel.getByLabel('Address').fill(`${fixture.url}/${transport}`);
      await panel.getByRole('button', { name: 'Find its tools' }).click();
      await expect(panel.getByRole('status')).toContainText('Not working');
      if (transport === 'sse') {
        await panel.getByText('More options', { exact: true }).click();
        await panel.getByRole('combobox', { name: 'How it is reached' }).click();
        await page.getByRole('option', { name: /^SSE/ }).click();
        await panel.getByRole('button', { name: 'Add header' }).click();
        await panel.getByLabel('Header 1 name').fill('Authorization');
        await panel.getByLabel('Header 1 value').fill(mcpFixtureAuthorization);
      } else
        await panel
          .getByLabel('Access key (optional)')
          .fill(mcpFixtureAuthorization.replace('Bearer ', ''));
      await panel.getByRole('button', { name: 'Check again' }).click();
      await expect(panel.getByRole('status')).toContainText('It offers 1 tool.');
      const tool = panel.getByRole('switch', { name: new RegExp(`^${transport} lookup`, 'i') });
      // A tool the server offers stays off until the administrator vouches for it.
      await expect(tool).not.toBeChecked();
      await tool.click();
      await panel.getByRole('button', { name: 'Add', exact: true }).last().click();
      await expect(panel).toBeHidden();
    }

    const row = page.getByRole('button', { name: /^Http fixture/ });
    const opened = page.getByRole('dialog', { name: 'Http fixture' });
    await row.click();
    // Opening it asks the server with the saved key.
    await expect(opened.getByRole('status')).toContainText('It offers 1 tool.');
    await expect(opened.getByRole('alert')).toHaveCount(0);
    await opened.getByText('More options', { exact: true }).click();
    await opened.getByLabel('Address').fill(`${fixture.url}/different`);
    await opened.getByRole('button', { name: 'Check again' }).click();
    await expect(opened.getByRole('status')).toContainText('Replace or clear stored headers');
    await opened.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(opened.getByRole('alert')).toContainText('Replace or clear stored headers');
    await opened.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Discard changes' }).click();
    await expect(opened).toBeHidden();

    await page.goto('/');
    await openNewAgent(page);
    await page.getByRole('radio', { name: 'Customer Support', exact: true }).check();
    await page.getByLabel(/^Name/).fill('Resource fixture agent');
    await page.getByRole('button', { name: 'Create agent', exact: true }).click();
    await expect(page).toHaveURL(/\/agents\//);
    await openAgentPlace(page, 'skills');
    await page.getByRole('checkbox', { name: 'Release check' }).check();
    await page.getByRole('button', { name: 'Save skills' }).click();
    await expect(page.getByText('Skills saved.')).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Release check' })).toBeChecked();
    await openAgentPlace(page, 'connected tools');
    for (const transport of ['http', 'sse'] as const) {
      await page.getByRole('checkbox', { name: `${transport}-fixture` }).check();
      const grant = page.getByRole('checkbox', { name: `${transport}_lookup` });
      await expect(grant).not.toBeChecked();
      await grant.check();
    }
    await page.getByRole('button', { name: 'Save connected tools' }).click();
    await expect(page.getByText('Connected tools saved.')).toBeVisible();

    await page.reload();
    await openAgentPlace(page, 'skills');
    await expect(page.getByRole('checkbox', { name: 'Release check' })).toBeChecked();
    await openAgentPlace(page, 'connected tools');
    await expect(page.getByRole('checkbox', { name: 'http_lookup' })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: 'sse_lookup' })).toBeChecked();

    const [agent] = await sql`SELECT id FROM agents WHERE name='Resource fixture agent'`;
    await sql`UPDATE agents SET budgets=budgets || '{"dailySpendCents":null,"monthlySpendCents":null}'::jsonb WHERE id=${agent.id}`;
    const [version] =
      await sql`SELECT id FROM agent_configurations WHERE agent_id=${agent.id} ORDER BY version DESC LIMIT 1`;
    const asked = 'Check the fixture resources.';
    await promisify(execFile)(
      'bun',
      [
        '--no-env-file',
        require.resolve('./fixtures/session-resources.ts'),
        agent.id,
        version.id,
        'release-check',
        asked,
      ],
      {
        env: {
          ...process.env,
          DATABASE_URL: databaseUrl,
          OPENROUTER_API_KEY: 'local-model-fixture',
          ORBIT_ENCRYPTION_KEY: 'a'.repeat(64),
          MCP_PRIVATE_HOSTS: '127.0.0.1,localhost',
        },
      },
    );
    const grants = async () => [
      ...(await sql`SELECT m.name, a.tool_names FROM agent_mcp_connections a
        JOIN mcp_connections m ON m.id=a.connection_id WHERE a.agent_id=${agent.id} ORDER BY m.name`),
    ];
    expect(fixture.calls.toSorted()).toEqual(['http_lookup', 'sse_lookup']);

    await page.reload();
    await openAgentPlace(page, 'try it out');
    await page.getByText('Earlier tries', { exact: true }).click();
    await page.getByRole('button', { name: new RegExp(asked) }).click();
    const did = page.getByRole('log').getByRole('list', { name: 'What it did' });
    await expect(did).toContainText('Load skill');
    await expect(did).toContainText('http lookup');
    await expect(did).toContainText('sse lookup');

    await page.goto('/skills');
    await expect(page.getByRole('button', { name: /^Release check/ })).toContainText(
      'Used by Resource fixture agent',
    );
    await page.goto('/mcp');
    await expect(row).toContainText('Used by Resource fixture agent');
    await row.click();
    await opened.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(opened).toBeHidden();
    expect(await grants()).toEqual([
      { name: 'http-fixture', tool_names: ['http_lookup'] },
      { name: 'sse-fixture', tool_names: ['sse_lookup'] },
    ]);
    await row.click();
    await opened.getByText('More options', { exact: true }).click();
    await opened.getByLabel('Address').fill(`${fixture.url}/different`);
    await opened.getByRole('switch', { name: 'Forget the saved key and headers' }).check();
    await opened.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(opened).toBeHidden();
    expect(await grants()).toEqual([
      { name: 'http-fixture', tool_names: [] },
      { name: 'sse-fixture', tool_names: ['sse_lookup'] },
    ]);
  } finally {
    fixture.close();
  }
});

test('skills and MCP library UI across empty, create, data and themes', async ({ page }) => {
  test.setTimeout(240000);
  await signIn(page);

  for (const mode of ['light', 'dark'] as const) {
    await setTheme(page, mode);

    await page.goto('/skills');
    await expect(page.getByRole('heading', { name: 'Skills', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'No skills yet' })).toBeVisible();
    await shot(page, `skills-empty-desktop-${mode}`, { width: 1440, height: 900 });
    await shot(page, `skills-empty-mobile-${mode}`, { width: 390, height: 844 });
    await page.setViewportSize({ width: 390, height: 844 });
    const library = page.getByRole('navigation', { name: 'Library', exact: true });
    await expect(library.getByRole('link', { name: 'Skills' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(library.getByRole('link', { name: 'Connected tools' })).toBeVisible();

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Add skill', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'New skill' })).toBeVisible();
    await shot(page, `skills-create-desktop-${mode}`, { width: 1440, height: 900 });
    await page.keyboard.press('Escape');

    await page.goto('/mcp');
    await expect(page.getByRole('heading', { name: 'Connected tools', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Nothing connected yet' })).toBeVisible();
    await expect(
      page
        .getByRole('navigation', { name: 'Library', exact: true })
        .getByRole('link', { name: 'Connected tools' }),
    ).toHaveAttribute('aria-current', 'page');
    await shot(page, `mcp-empty-desktop-${mode}`, { width: 1440, height: 900 });
    await shot(page, `mcp-empty-mobile-${mode}`, { width: 390, height: 844 });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Add connected tools', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Add connected tools' })).toBeVisible();
    await shot(page, `mcp-create-desktop-${mode}`, { width: 1440, height: 900 });
    await page.keyboard.press('Escape');
  }

  await setTheme(page, 'light');
  await page.goto('/skills');
  await page.getByRole('button', { name: 'Add skill', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('Research brief');
  await page.getByText('More options', { exact: true }).click();
  await expect(page.getByLabel('Short name')).toHaveValue('research-brief');
  await page.getByLabel('When to use it').fill('Use when drafting a research summary.');
  const body = page.getByLabel('What to do');
  const preview = page.getByRole('tab', { name: 'Preview', exact: true });
  await preview.click();
  await page.getByRole('button', { name: 'Create skill', exact: true }).click();
  await expect(body).toBeFocused();
  await body.fill('Collect sources first.');
  await body.press('ControlOrMeta+a');
  await page.getByRole('button', { name: 'Bold', exact: true }).click();
  await expect(body).toHaveValue('**Collect sources first.**');
  await body.press('ControlOrMeta+z');
  await expect(body).toHaveValue('Collect sources first.');
  const markdown =
    '# Research brief\n\n- Note claims\n- Cite links\n\n| Source | Status |\n| --- | --- |\n| Reports | Reviewed |';
  await body.fill(markdown);
  await page.getByRole('tab', { name: 'Split', exact: true }).click();
  await expect(body).toBeVisible();
  await expect(page.locator('.markdown-preview h1')).toHaveText('Research brief');
  await expect(
    page.locator('.markdown-preview').getByRole('cell', { name: 'Reviewed' }),
  ).toBeVisible();
  await preview.click();
  await page.getByRole('button', { name: 'Create skill', exact: true }).click();
  await expect(page.getByText('Research brief').first()).toBeVisible();
  const searchSkills = page.getByRole('searchbox', { name: 'Search skills' });
  await searchSkills.fill('nothing like it');
  await searchSkills.press('Enter');
  await expect(page.getByText('Nothing matches “nothing like it”.')).toBeVisible();
  await searchSkills.fill('research');
  await searchSkills.press('Enter');
  await expect(page).toHaveURL(/q=research/);
  await page.reload();
  await expect(searchSkills).toHaveValue('research');
  await page.getByRole('button', { name: /^Research brief/ }).click();
  await expect(body).toHaveValue(markdown);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /^Research brief/ })).toBeFocused();

  await page.goto('/mcp');
  const panel = page.getByRole('dialog');
  await page.getByRole('button', { name: 'Add connected tools', exact: true }).click();
  await panel.getByLabel('Name', { exact: true }).fill('docs-mcp');
  await panel.getByLabel('Address').fill('http://127.0.0.1:9/mcp');
  await panel.getByLabel('Access key (optional)').fill('test-token');
  // A server that does not list its tools: the name is written by hand.
  await panel.getByRole('button', { name: 'Find its tools' }).click();
  await expect(panel.getByRole('status')).toContainText('Not working');
  await panel.getByText('A tool is missing', { exact: true }).click();
  await panel.getByLabel('Tool name').fill('search_docs');
  await panel.getByRole('button', { name: 'Add', exact: true }).first().click();
  await expect(panel.getByRole('switch', { name: 'Search docs' })).not.toBeChecked();
  await panel.getByRole('switch', { name: 'Search docs' }).check();
  await panel.getByRole('button', { name: 'Add', exact: true }).last().click();
  await expect(panel).toBeHidden();
  await expect(page.getByRole('button', { name: /^Docs mcp/ })).toContainText('Search docs');

  await page.goto('/');
  await openNewAgent(page);
  await page.getByRole('radio', { name: 'Customer Support', exact: true }).check();
  await page.getByLabel(/^Name/).fill('Support desk');
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page).toHaveURL(/\/agents\//);
  const agentUrl = page.url();

  for (const mode of ['light', 'dark'] as const) {
    await setTheme(page, mode);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/skills');
    await expect(page.getByRole('button', { name: /^Research brief/ })).toBeVisible();
    await shot(page, `skills-list-desktop-${mode}`, { width: 1440, height: 900 });
    await shot(page, `skills-list-mobile-${mode}`, { width: 390, height: 844 });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: /^Research brief/ }).click();
    await expect(page.getByRole('heading', { name: 'Research brief' })).toBeVisible();
    await shot(page, `skills-edit-desktop-${mode}`, { width: 1440, height: 900 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `test-results/skills-edit-mobile-${mode}.png`, fullPage: true });
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/mcp');
    await expect(page.getByRole('button', { name: /^Docs mcp/ })).toBeVisible();
    await shot(page, `mcp-list-desktop-${mode}`, { width: 1440, height: 900 });
    await shot(page, `mcp-list-mobile-${mode}`, { width: 390, height: 844 });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: /^Docs mcp/ }).click();
    await expect(page.getByRole('dialog', { name: 'Docs mcp' })).toBeVisible();
    await page.getByText('More options', { exact: true }).click();
    await expect(page.getByText('Forget the saved key and headers')).toBeVisible();
    await shot(page, `mcp-edit-desktop-${mode}`, { width: 1440, height: 900 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: `test-results/mcp-edit-mobile-${mode}.png`,
      fullPage: true,
    });
    await page.keyboard.press('Escape');
  }

  for (const mode of ['light', 'dark'] as const) {
    await setTheme(page, mode);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(agentUrl);
    await openAgentPlace(page, 'skills');
    await expect(page.getByRole('heading', { name: 'Skills', exact: true })).toBeVisible();
    await expect(page.getByText('Research brief').first()).toBeVisible();
    await shot(page, `access-skills-desktop-${mode}`, { width: 1440, height: 900 });
    await openAgentPlace(page, 'connected tools');
    await expect(page.getByRole('heading', { name: 'Connected tools', exact: true })).toBeVisible();
    await expect(page.getByText('docs-mcp').first()).toBeVisible();
    await shot(page, `access-mcp-desktop-${mode}`, { width: 1440, height: 900 });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('combobox', { name: 'Settings section', exact: true }).click();
    await page.getByRole('option', { name: 'Skills', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Skills', exact: true })).toBeVisible();
    await shot(page, `access-skills-mobile-${mode}`, { width: 390, height: 844 });
    await page.getByRole('combobox', { name: 'Settings section', exact: true }).click();
    await page.getByRole('option', { name: 'Connected tools', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Connected tools', exact: true })).toBeVisible();
    await shot(page, `access-mcp-mobile-${mode}`, { width: 390, height: 844 });
  }

  await setTheme(page, 'light');
  await page.goto('/skills');
  await shot(page, 'skills-desktop-1440x900', { width: 1440, height: 900 });
  await shot(page, 'skills-mobile-390x844', { width: 390, height: 844 });
  await page.goto('/mcp');
  await shot(page, 'mcp-desktop-1440x900', { width: 1440, height: 900 });
  await shot(page, 'mcp-mobile-390x844', { width: 390, height: 844 });
});
