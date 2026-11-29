import { execFileSync } from 'node:child_process';

import { expect, type Page, test } from '@playwright/test';

import { DEMO_AGENTS } from '@/lib/seed/ids';

import { openConfigurationSection } from './workspace-nav';

test.use({ video: 'on' });

async function expectComposerAtBottom(page: Page) {
  const composer = page.getByRole('textbox', { name: 'Your message' });
  await expect(composer).toBeInViewport({ ratio: 1 });
  const gap = await composer.evaluate(
    (field) => window.innerHeight - field.getBoundingClientRect().bottom,
  );
  expect(gap).toBeLessThanOrEqual(28);
  expect(gap).toBeGreaterThanOrEqual(0);
}

test('an administrator can review a proposal and approve its exact change on mobile', async ({
  page,
}, testInfo) => {
  const email = 'admin@example.com';
  execFileSync('bun', ['run', 'db:seed:demo', '--reset'], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      AUTH_DISABLED: 'false',
      ORBIT_ADMIN_EMAIL: email,
      DATABASE_URL: 'postgres://orbit:orbit_dev@localhost:5432/orbit_test',
    },
  });
  await page.goto('/login');
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel(/^Password/).fill('test-only-password-123456');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/agents/${DEMO_AGENTS.john}`);
  await page.getByRole('link', { name: 'Admin chat' }).click();
  const proposal = page.getByRole('article', { name: 'Proposed configuration change' });
  await expect(proposal.getByRole('heading', { name: 'Engagement criteria' })).toBeVisible();
  const proposedText = await proposal.locator('dd').last().innerText();
  await proposal.scrollIntoViewIfNeeded();
  await expectComposerAtBottom(page);
  await page.screenshot({ path: testInfo.outputPath('proposal.png') });

  await page.setViewportSize({ width: 390, height: 844 });
  const approve = proposal.getByRole('button', { name: 'Approve and save v3' });
  await approve.scrollIntoViewIfNeeded();
  await expectComposerAtBottom(page);
  await page.screenshot({ path: testInfo.outputPath('proposal-mobile.png') });
  await approve.click();
  await expect(proposal.getByText('Approved and saved as v3.')).toBeVisible();
  await page.reload();
  await expect(proposal.getByText('Approved and saved as v3.')).toBeVisible();
  await expect(proposal.getByRole('button')).toHaveCount(0);
  await proposal.screenshot({ path: testInfo.outputPath('saved-receipt.png') });

  await page.getByRole('link', { name: 'Edit configuration' }).click();
  await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toBeEditable();
  await openConfigurationSection(page, 'Behaviour');
  await expect(page.getByRole('textbox', { name: /^Engagement criteria/ })).toHaveValue(
    proposedText,
  );
});
