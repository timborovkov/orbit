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
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
  const chat = `/agents/${DEMO_AGENTS.john}/chat`;
  await page.goto(chat);
  const question = 'What made this demo request worth prioritizing?';
  const input = page.getByRole('textbox', { name: 'Your message' });
  await input.fill(question);
  await input.press('Enter');
  await expect(page.getByText(question, { exact: true })).toHaveCount(1);
  await expect(page.getByText('Waiting for the worker…')).toBeVisible();
  const sql = postgres(env.DATABASE_URL);
  try {
    const [run] =
      await sql`select id from simulation_runs where agent_id=${DEMO_AGENTS.john} and origin='admin_chat' and actor=${env.ORBIT_ADMIN_EMAIL} and input=${question}`;
    const worker = execFile(
      'bun',
      ['--no-env-file', require.resolve('./fixtures/admin-chat-stream.ts'), run.id],
      {
        env: { ...env, OPENROUTER_API_KEY: 'fixture' },
        timeout: 30000,
      },
    );
    try {
      const partial = page.getByText('This team requested a demo', { exact: true });
      await expect(partial).toBeVisible();
      const cards = page.getByRole('article', { name: 'Proposed configuration change' });
      await expect(cards).toHaveCount(1); // Only the pre-existing demo proposal.
      await page.screenshot({ path: testInfo.outputPath('streaming-reply.png') });
      worker.stdin?.end();
      await expect(
        page.getByText('This team requested a demo and gave a timeline.', { exact: true }),
      ).toBeVisible();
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
  } finally {
    await sql.end();
  }
});
