import { expect, type Page } from '@playwright/test';

// Views that share an area only render their tab while that area is open.
const areaViews: Record<string, string[]> = {
  Inbox: ['Approvals', 'X Reply Review', 'Email', 'X DMs', 'Follow-ups'],
  Activity: ['History', 'Following'],
  Settings: ['Configuration', 'Routines', 'Access'],
};

/** Open a workspace task tab, using the compact Select on narrow viewports. */
export async function openWorkspaceTab(page: Page, name: string | RegExp) {
  const pattern = typeof name === 'string' ? new RegExp(`^${name}`) : name;
  const tab = page.getByRole('tab', { name: pattern });
  const select = page.getByRole('combobox', { name: 'Agent workspace section', exact: true });

  if (!(await page.evaluate(() => matchMedia('(max-width: 600px)').matches))) {
    const area = Object.keys(areaViews).find((label) =>
      areaViews[label].some((view) => pattern.test(view)),
    );
    if (area) {
      const areaTab = page
        .getByRole('tablist', { name: 'Agent workspace', exact: true })
        .getByRole('tab', { name: new RegExp(`^${area}`) });
      await areaTab.click({ timeout: 15000 });
      await expect(areaTab).toHaveAttribute('aria-selected', 'true');
    }
    await tab.first().click({ timeout: 15000 });
    await expect(tab.first()).toHaveAttribute('aria-selected', 'true');
    return;
  }

  await select.click({ timeout: 15000 });
  await page.getByRole('option', { name: pattern }).click();
}

/** Open an Access subsection, using the compact Select on narrow viewports. */
export async function openAccessSection(page: Page, name: string) {
  const button = page.locator('.access-sections button', { hasText: name });
  const select = page.getByRole('combobox', { name: 'Access section', exact: true });

  await expect(button.or(select).first()).toBeVisible({ timeout: 15000 });

  if ((await button.count()) > 0 && (await button.first().isVisible())) {
    await button.first().click();
    return;
  }

  await select.click();
  await page.getByRole('option', { name, exact: true }).click();
}

/** Open a configuration panel using its visible section title. */
export async function openConfigurationSection(page: Page, name: string) {
  await page
    .getByRole('navigation', { name: 'Configuration sections', exact: true })
    .getByRole('button', { name: new RegExp(`^${name}\\b`) })
    .click();
}
