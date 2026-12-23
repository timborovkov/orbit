import { createHash } from 'node:crypto';

import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import postgres from 'postgres';

import { truncateWorkspaceFixtures } from './fixture-cleanup';
import { chooseTheme, openAgentPlace, openNewAgent } from './workspace-nav';

const sql = postgres('postgres://orbit:orbit_dev@localhost:5432/orbit_test');
const email = 'admin@example.com';
const password = 'test-only-password-123456';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
async function signIn(page: Page) {
  const login = await page.goto('/login');
  expect(login?.headers()).toMatchObject({
    'x-frame-options': 'DENY',
    'content-security-policy': "frame-ancestors 'none'",
    'x-content-type-options': 'nosniff',
  });
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Password/).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
}
async function create(page: Page, name: string, mission: string) {
  await openNewAgent(page);
  await page.getByLabel(/^Name/).fill(name);
  await page.getByLabel('What should it do?').fill(mission);
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await page.waitForURL(/\/agents\//);
  await page.goto('/');
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}
async function accessible(page: Page) {
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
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
test('private login, persisted workspace, keyboard dialog, themes and screenshots', async ({
  page,
}) => {
  test.setTimeout(120000);
  await page.goto('/');
  await expect(page).toHaveURL(/login/);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('body')).toHaveCSS('font-family', /IBM Plex Sans Variable/);
  expect(await page.evaluate(() => document.fonts.check('400 14px "IBM Plex Sans Variable"'))).toBe(
    true,
  );
  for (const mode of ['dark', 'light']) {
    await page
      .getByRole('radio', { name: mode.charAt(0).toUpperCase() + mode.slice(1), exact: true })
      .check();
    await page.screenshot({ path: `test-results/login-${mode}.png` });
    await accessible(page);
  }
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Password/).fill('wrong');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Check your credentials' })).toBeVisible();
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'No agents yet' })).toBeVisible();
  await page.screenshot({ path: 'test-results/empty-workspace.png', fullPage: true });
  await accessible(page);
  await page.goto('/agents');
  const trigger = page.getByRole('button', { name: 'New agent', exact: true });
  await trigger.click();
  const draftName = page.getByLabel(/^Name/);
  await expect(draftName).toBeFocused();
  await draftName.fill('Draft agent');
  // Neither a click beside the panel nor Escape throws away what was written.
  const discard = page.getByRole('alertdialog', { name: 'Discard your changes?' });
  await page.mouse.click(4, 140);
  await discard.getByRole('button', { name: 'Keep editing' }).click();
  await expect(draftName).toHaveValue('Draft agent');
  await draftName.focus();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('What should it do?')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('radio', { name: 'None', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Create agent', exact: true })).toBeFocused();
  // The panel keeps the focus: its first control follows its last one.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Create agent', exact: true })).toBeFocused();
  const job = (name: string) => page.getByRole('radio', { name, exact: true });
  await job('Customer Support').check();
  await expect(page.getByLabel('What should it do?')).not.toHaveValue('');
  await page.getByLabel('What should it do?').fill('A custom mission');
  await job('Sales and GTM').check();
  await expect(page.getByLabel('What should it do?')).toHaveValue('A custom mission');
  await page.getByRole('button', { name: 'Use the template’s words' }).click();
  await expect(page.getByLabel('What should it do?')).not.toHaveValue('A custom mission');
  await expect(page.getByLabel('What should it do?')).not.toHaveValue('');
  await page.keyboard.press('Escape');
  await discard.getByRole('button', { name: 'Discard changes' }).click();
  await expect(discard).toBeHidden();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(trigger).toBeFocused();
  await create(
    page,
    'Sarah',
    'Resolve customer questions using approved knowledge and escalate when a human is needed.',
  );
  await create(
    page,
    'John',
    'Research relevant opportunities and arrange product demos with interested prospects.',
  );
  await create(
    page,
    'Alex',
    'Identify useful connections and seek consent before making an introduction.',
  );
  expect((await sql`SELECT lifecycle FROM agents WHERE name='Sarah'`)[0]).toMatchObject({
    lifecycle: 'shadow',
  });
  const releaseRequest = page.waitForRequest(
    (request) => request.method() === 'POST' && Boolean(request.headers()['next-action']),
  );
  await page.getByRole('button', { name: 'Resume sending' }).click();
  await expect(page.getByRole('button', { name: 'Pause all sending' })).toBeVisible();
  expect((await sql`SELECT paused FROM controls`)[0].paused).toBe(false);
  const captured = await releaseRequest;
  const body = captured.postDataBuffer();
  if (!body) throw new Error('Expected a pause mutation body');
  const replay = await page.request.post('/', {
    data: body,
    headers: {
      origin: 'http://localhost:3000',
      'next-action': captured.headers()['next-action'],
      'content-type': captured.headers()['content-type'],
    },
  });
  expect(replay.ok()).toBe(true);
  expect((await sql`SELECT paused FROM controls`)[0].paused).toBe(false);

  // The screenshot represents the safer paused default after exercising both real mutations.
  await page.getByRole('button', { name: 'Pause all sending' }).click();
  await expect(page.getByRole('button', { name: 'Resume sending' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sarah', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await chooseTheme(page, 'Auto');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(10, 10, 10)');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(250, 250, 250)');
  await page.getByRole('button', { name: /^Account/ }).click();
  await expect(page.getByRole('menuitemradio', { name: 'Auto', exact: true })).toBeChecked();
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'auto');
  for (const mode of ['dark', 'light']) {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await chooseTheme(page, mode === 'dark' ? 'Dark' : 'Light');
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: width >= 1024 ? 1000 : 844 });
      await page.evaluate(() => scrollTo(0, 0));
      await noOverflow(page);
      await accessible(page);
      if (width === 1440 || width === 390)
        await page.screenshot({
          path: `test-results/dashboard-${width === 1440 ? 'desktop' : 'mobile'}-${mode}.png`,
          fullPage: true,
        });
    }
  }
  await page.setViewportSize({ width: 320, height: 480 });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  expect((await page.getByRole('banner').boundingBox())?.y).toBe(0);
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('link', { name: 'Home' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openNewAgent(page);
  await accessible(page);
  await page.screenshot({ path: 'test-results/create-agent.png' });
  await page.keyboard.press('Escape');
  const cookie = (await page.context().cookies()).find((c) => c.name === 'orbit-session');
  expect(cookie?.httpOnly).toBe(true);
  expect(cookie?.sameSite).toBe('Strict');
  await page.getByRole('button', { name: /^Account/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/login/);
  await page.goto('/');
  await expect(page).toHaveURL(/login/);
});
test('validation, failed requests and pending feedback preserve entries', async ({ page }) => {
  await signIn(page);
  await openNewAgent(page);
  await page.getByLabel(/^Name/).fill('   ');
  await page.getByLabel('What should it do?').fill('Help customers.');
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  expect(
    await page.getByLabel(/^Name/).evaluate((field: HTMLInputElement) => field.validity.valid),
  ).toBe(false);
  await expect(page.getByLabel(/^Name/)).toBeFocused();
  await expect(page.getByLabel('What should it do?')).toHaveValue('Help customers.');
  await page.getByLabel(/^Name/).fill('Sarah');
  let release: () => void = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/*', async (route) => {
    if (route.request().method() === 'POST' && route.request().headers()['next-action']) {
      await blocked;
      await route.fulfill({ status: 503, body: 'Service unavailable' });
    } else await route.continue();
  });
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeVisible();
  release();
  await expect(page.getByRole('dialog').locator('.form-error')).toContainText(
    'Check your connection and try again',
  );
  await expect(page.getByLabel(/^Name/)).toHaveValue('Sarah');
  await expect(page.getByLabel('What should it do?')).toHaveValue('Help customers.');
  await page.unrouteAll();
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Agent created' })).toBeVisible();
  await expect(page).toHaveURL(/\/agents\//);
  expect((await sql`SELECT count(*)::int AS count FROM agents`)[0].count).toBe(1);
});
test('worst-case content, full missions, text zoom, RTL and touch controls', async ({ page }) => {
  test.setTimeout(60000);
  await signIn(page);
  const name =
    'Aleksandra Wiśniewska-Kowalczyk · Customer relationships and technical partnerships';
  const mission =
    'Build trusted relationships with customers, answer technical questions using approved sources, and keep every commitment visible. '
      .repeat(15)
      .slice(0, 2000);
  await create(page, name.slice(0, 80), mission);
  await page.setViewportSize({ width: 320, height: 844 });
  await noOverflow(page);
  await accessible(page);
  await page.screenshot({ path: 'test-results/stress-mobile.png', fullPage: true });
  await page
    .getByRole('main')
    .getByRole('link', { name: name.slice(0, 80) })
    .click();
  await openAgentPlace(page, 'brief');
  await expect(page.getByText(mission.trim(), { exact: true })).toBeVisible();
  await noOverflow(page);
  await accessible(page);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await noOverflow(page);
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
    document.documentElement.dir = 'rtl';
  });
  await noOverflow(page);
  await page.screenshot({ path: 'test-results/stress-rtl.png', fullPage: true });
  await page.evaluate(() => {
    document.documentElement.dir = 'ltr';
  });
  await openNewAgent(page);
  await expect(page.getByLabel(/^Name/)).toHaveCSS('font-size', '16px');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(page.getByRole('button', { name: 'Create agent', exact: true })).toHaveCSS(
    'transition-duration',
    '0s',
  );
});
test('expired and revoked sessions, forged cookies, and durable login limits', async ({
  page,
  context,
}) => {
  for (const [token, fingerprint, expiry] of [
    ['expired', digest(password), new Date(Date.now() - 1000)],
    ['revoked', digest('old-password'), new Date(Date.now() + 3600000)],
  ] as const) {
    await sql`INSERT INTO sessions VALUES (${digest(token)},${email},${fingerprint},${expiry})`;
    await context.addCookies([
      { name: 'orbit-session', value: token, url: 'http://localhost:3000' },
    ]);
    await page.goto('/');
    await expect(page).toHaveURL(/login/);
  }
  await context.addCookies([
    { name: 'orbit-session', value: 'forged', url: 'http://localhost:3000' },
  ]);
  await page.goto('/');
  await expect(page).toHaveURL(/login/);
  await sql`INSERT INTO login_attempts VALUES ('admin',10,now())`;
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Password/).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Try again in 15 minutes' }),
  ).toBeVisible();
});

test('login layout, password visibility and errors across themes and screen sizes', async ({
  page,
}) => {
  test.setTimeout(90000);
  await page.goto('/login');
  for (const mode of ['dark', 'light']) {
    await page
      .getByRole('radio', { name: mode === 'dark' ? 'Dark' : 'Light', exact: true })
      .check();
    for (const width of [1440, 1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: width >= 1024 ? 1000 : 844 });
      await noOverflow(page);
      await expect(page.getByLabel(/^Email/)).toBeVisible();
      await expect(page.getByLabel(/^Password/)).toBeVisible();
      await accessible(page);
      if (width === 1440 || width === 390) {
        await page.screenshot({
          path: `test-results/login-${width === 1440 ? 'desktop' : 'mobile'}-${mode}.png`,
          fullPage: true,
        });
      }
    }
  }
  await page.getByLabel(/^Password/).fill('test-only-visible-password');
  await page.getByRole('button', { name: 'Show password', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel(/^Password/)).toHaveAttribute('type', 'text');
  await expect(page.getByLabel(/^Password/)).toHaveValue('test-only-visible-password');
  await page.getByRole('button', { name: 'Hide password', exact: true }).click();
  await expect(page.getByLabel(/^Password/)).toHaveAttribute('type', 'password');
  await page.getByLabel(/^Email/).fill(email);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator('#login-error')).toContainText('Check your credentials');
  await page.setViewportSize({ width: 390, height: 500 });
  await page.getByRole('button', { name: 'Sign in', exact: true }).scrollIntoViewIfNeeded();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeInViewport();
  await noOverflow(page);
  await accessible(page);
  await page.screenshot({ path: 'test-results/login-error-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 320, height: 844 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await noOverflow(page);
  await expect(page.getByRole('button', { name: 'Show password', exact: true })).toBeVisible();
});

test('agent directory filters and agent tasks can be reopened by URL', async ({ page }) => {
  await signIn(page);
  await create(page, 'Atlas', 'Review incoming reports.');
  await page
    .getByRole('navigation', { name: 'Workspace', exact: true })
    .getByRole('link', { name: 'All agents', exact: true })
    .click();
  const search = page.getByRole('searchbox', { name: 'Search agents' });
  // A handful of agents needs no search.
  await expect(search).toHaveCount(0);
  await sql`INSERT INTO agents(name, mission) SELECT 'Filler ' || n, 'Fill the list.' FROM generate_series(1, 5) AS s(n)`;
  await sql`INSERT INTO agent_configurations(agent_id, version, config, actor)
    SELECT a.id, 1, t.config, 'test' FROM agents a, templates t WHERE t.id = 'support' AND a.name LIKE 'Filler%'`;
  await page.reload();
  await search.pressSequentially('incoming');
  await expect(search).toHaveValue('incoming');
  await expect(
    page.getByRole('main').getByRole('link', { name: 'Atlas', exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(search).toHaveValue('incoming');
  await search.fill('no matches');
  await expect(page.getByText('No agent matches.')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByRole('main').getByRole('link', { name: 'Atlas', exact: true }).click();
  const tab = (name: string) =>
    page
      .getByRole('navigation', { name: 'Agent', exact: true })
      .getByRole('link', { name, exact: true });
  await tab('Brief').click();
  await expect(page).toHaveURL(/\/brief$/);
  await page.reload();
  await expect(tab('Brief')).toHaveAttribute('aria-current', 'page');
  await tab('Activity').click();
  await expect(tab('Activity')).toHaveAttribute('aria-current', 'page');
  await page.goBack();
  await expect(tab('Brief')).toHaveAttribute('aria-current', 'page');
});

test('a new agent is guided from its model key to a first try', async ({ page }) => {
  await signIn(page);
  await openNewAgent(page);
  await page.getByLabel(/^Name/).fill('Billing assistant');
  await page.getByLabel('What should it do?').fill('Help customers with invoices.');
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(page).toHaveURL(/\/agents\/[^?]+$/);
  const setup = page.getByRole('region', { name: 'Get Billing assistant working' });
  const step = setup.locator('[aria-current="step"]');
  await expect(step.getByRole('heading', { name: 'Connect an AI model' })).toBeVisible();
  await step.getByRole('button', { name: 'Add the key' }).click();
  await page.getByLabel('OpenRouter API key').fill('local-test-key');
  await page.getByRole('button', { name: 'Save key' }).click();
  // A blank agent has a mission but nobody has told it how to work yet.
  await expect(step.getByRole('heading', { name: 'Write its brief' })).toBeVisible();
  await step.getByRole('button', { name: 'Write its instructions' }).click();
  await expect(page.getByLabel('Its job')).toHaveValue('Help customers with invoices.');
  await page.getByLabel('Instructions', { exact: true }).fill('Answer from the invoice history.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(step.getByRole('heading', { name: 'Choose where it works' })).toBeVisible();
  const [saved] = await sql`SELECT config FROM agent_configurations ORDER BY version DESC LIMIT 1`;
  expect(saved.config).toMatchObject({
    name: 'Billing assistant',
    mission: 'Help customers with invoices.',
    instructions: 'Answer from the invoice history.',
  });
  await step.getByRole('button', { name: 'Create an address' }).click();
  await expect(step.getByRole('heading', { name: 'Try it out' })).toBeVisible();
  const address = page.getByText(/@inbound\.example\.test$/).first();
  await expect(address).toBeVisible();
  const registered = await address.textContent();
  await page.reload();
  await expect(address).toHaveText(registered!);
  await accessible(page);
  // Nothing has finished yet, so going live is not on offer.
  await expect(page.getByRole('button', { name: 'Go live' })).toHaveCount(0);
  await step.getByRole('link', { name: 'Try it out' }).click();
  await expect(page).toHaveURL(/\/try$/);
});
test('agent pages state what is true and hold no field until something is edited', async ({
  page,
}) => {
  await signIn(page);
  await create(page, 'Quiet page agent', 'Answer questions about the product.');
  const { id } = (await sql`SELECT id FROM agents`)[0];
  // Messages, switches and the choice of how much it may do are used in place.
  const fields = page.locator(
    'main :is(input, textarea, select, [role=combobox]):visible:not([type=radio], [type=file], [name=message])',
  );
  for (const place of ['', '/activity', '/brief', '/abilities', '/settings']) {
    await page.goto(`/agents/${id as string}${place}`, { waitUntil: 'networkidle' });
    await expect(fields, place).toHaveCount(0);
  }
  // Arriving by the tabs keeps the step back inside the console, which can ask first.
  const tabs = page.getByRole('navigation', { name: 'Agent', exact: true });
  await tabs.getByRole('link', { name: 'Brief', exact: true }).click();
  await expect(page).toHaveURL(/\/brief$/);
  await tabs.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: /^Spending limits/ }).click();
  await expect(page.getByRole('dialog').getByRole('spinbutton').first()).toBeVisible();

  // One edit is enough to be asked before going back, and keeping it stays on the page.
  await page.getByRole('dialog').getByRole('spinbutton').first().fill('7');
  await page.evaluate(() => {
    window.history.back();
  });
  const question = page.getByRole('alertdialog');
  await expect(question).toHaveCount(1);
  await question.getByRole('button', { name: /^Keep/ }).click();
  await expect(page.getByRole('dialog').getByRole('spinbutton').first()).toHaveValue('7');

  // An ability closes at once and leaves no step that opens it again.
  await page.goto(`/agents/${id as string}/activity`);
  await page.goto(`/agents/${id as string}/abilities`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Set up X' }).click();
  await page.locator('.ability-row .ability-open').first().click();
  await expect(page).toHaveURL(/routine=/);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).not.toHaveURL(/routine=/);
  await page.goBack();
  await expect(page).toHaveURL(/\/activity$/);
});
