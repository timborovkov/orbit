import { execFile, execFileSync } from 'node:child_process';

import { expect, test } from '@playwright/test';
import postgres from 'postgres';

import { DEMO_AGENTS } from '@/lib/seed/ids';

import { orbitTestWebServer } from '../playwright.config';

test.use({ video: 'on' });

test('admin chat streams a private worker reply and exposes a proposal only on completion', async ({
  page,
}, testInfo) => {
  const env = { ...process.env, ...orbitTestWebServer.env, NODE_ENV: 'test' };
  execFileSync('bun', ['run', 'db:seed:demo', '--reset'], { env });
  await page.goto('/login');
  await page.getByLabel(/^Email/).fill(env.ORBIT_ADMIN_EMAIL);
  await page.getByLabel(/^Password/).fill(env.ORBIT_ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
  // Writing on Today opens the chat with the message sent.
  await page.goto(`/agents/${DEMO_AGENTS.john}`);
  const question = 'What made this demo request worth prioritizing?';
  const composer = page.getByRole('textbox', { name: /^Ask John something/ });
  await composer.fill(question);
  await composer.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/agents/${DEMO_AGENTS.john}/chat$`));
  const input = page.getByRole('textbox', { name: 'Your message' });
  await expect(page.getByText(question, { exact: true })).toHaveCount(1);
  await expect(page.getByText('Starting…')).toBeVisible();
  const worker = execFile(
    'bun',
    [
      '--no-env-file',
      require.resolve('./fixtures/session-worker.ts'),
      DEMO_AGENTS.john,
      JSON.stringify([
        {
          text: 'This team requested a demo and gave a timeline.',
          calls: [
            [
              'propose_configuration_change',
              {
                changes: [
                  {
                    field: 'engagementCriteria',
                    value: 'Prioritize demo requests with a timeline.',
                  },
                ],
              },
            ],
          ],
        },
        { text: 'The change waits for you.' },
      ]),
    ],
    { env: { ...env, OPENROUTER_API_KEY: 'fixture' }, timeout: 30000 },
  );
  try {
    await expect(page.getByText('This team requested a de', { exact: true })).toBeVisible();
    const cards = page.getByRole('article', { name: 'Suggested change' });
    await expect(cards).toHaveCount(1); // Only the pre-existing demo proposal.
    await page.screenshot({ path: testInfo.outputPath('streaming-reply.png') });
    worker.stdin?.end();
    await expect(page.getByText('The change waits for you.', { exact: true })).toBeVisible();
    await expect(
      page.getByText('This team requested a demo and gave a timeline.', { exact: true }),
    ).toHaveCount(1);
    await expect(cards).toHaveCount(2);
    await expect(page.getByText(question, { exact: true })).toHaveCount(1);
    await expect(input).toBeEnabled();
    await page.reload();
    await expect(cards).toHaveCount(2);
    await expect(page.getByText(question, { exact: true })).toHaveCount(1);
  } finally {
    worker.stdin?.end();
    worker.kill();
  }
});

test('a message to a paused agent waits for its work, and a stopped one takes none', async ({
  page,
}) => {
  const env = { ...process.env, ...orbitTestWebServer.env, NODE_ENV: 'test' };
  execFileSync('bun', ['run', 'db:seed:demo', '--reset'], { env });
  const sql = postgres(env.DATABASE_URL);
  try {
    await sql`UPDATE agents SET lifecycle='paused' WHERE id=${DEMO_AGENTS.john}`;
    await page.goto('/login');
    await page.getByLabel(/^Email/).fill(env.ORBIT_ADMIN_EMAIL);
    await page.getByLabel(/^Password/).fill(env.ORBIT_ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
    await page.goto(`/agents/${DEMO_AGENTS.john}`);
    const composer = page.getByRole('textbox', {
      name: 'Leave John a message for when you resume it',
    });
    await composer.fill('Only write to founders from now on.');
    await composer.press('Enter');
    await expect(composer).toHaveValue('');
    const waiting =
      await sql`SELECT i.source FROM session_inbox i JOIN agent_sessions s ON s.id=i.session_id
      WHERE s.agent_id=${DEMO_AGENTS.john} AND s.kind='mission' AND i.body='Only write to founders from now on.'`;
    expect(waiting).toEqual([{ source: 'administrator' }]);
    await sql`UPDATE agents SET lifecycle='stopped' WHERE id=${DEMO_AGENTS.john}`;
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Up next' })).toBeVisible();
    await expect(composer).toHaveCount(0);
  } finally {
    await sql.end();
  }
});
