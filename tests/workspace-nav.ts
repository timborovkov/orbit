import { expect, type Locator, type Page } from '@playwright/test';

// Views that share an area only render their tab while that area is open.
const areaViews: Record<string, string[]> = {
  Inbox: ['Approvals', 'X Reply Review', 'Email', 'X DMs', 'Follow-ups'],
  Activity: ['History', 'Following', 'Browser'],
};
// Settings has no row of views: each opens through its entry in the Settings list.
const settingsViews: Record<string, { tab: string; entry: string }> = {
  Configuration: { tab: 'configure', entry: 'Identity' },
  Routines: { tab: 'routines', entry: 'Routines' },
  Access: { tab: 'access', entry: 'Lifecycle' },
};

/** Open an entry of the Settings list, using the compact Select on narrow viewports. */
async function openSettingsEntry(page: Page, name: string) {
  const button = page
    .getByRole('navigation', { name: 'Settings sections', exact: true })
    .getByRole('button', { name, exact: true });
  const select = page.getByRole('combobox', { name: 'Settings section', exact: true });

  await expect(button.or(select).first()).toBeVisible({ timeout: 15000 });

  if (await button.isVisible()) {
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    return;
  }

  await select.click();
  await page.getByRole('option', { name, exact: true }).click();
  // The next step must not start before the chosen editor is showing.
  await expect(select).toHaveText(name);
}

/** Open a workspace task tab, using the compact Select on narrow viewports. */
export async function openWorkspaceTab(page: Page, name: string | RegExp) {
  const pattern = typeof name === 'string' ? new RegExp(`^${name}`) : name;
  const tab = page.getByRole('tab', { name: pattern });
  const select = page.getByRole('combobox', { name: 'Agent workspace section', exact: true });

  const compact = await page.evaluate(() => matchMedia('(max-width: 600px)').matches);
  const settings = Object.keys(settingsViews).find((view) => pattern.test(view));
  if (settings) {
    const { tab: id, entry } = settingsViews[settings];
    if (compact) {
      await select.click({ timeout: 15000 });
      await page.getByRole('option', { name: 'Settings', exact: true }).click();
    } else {
      const areaTab = page
        .getByRole('tablist', { name: 'Agent workspace', exact: true })
        .getByRole('tab', { name: /^Settings/ });
      await areaTab.click({ timeout: 15000 });
      await expect(areaTab).toHaveAttribute('aria-selected', 'true');
    }
    // Settings reopens its last view, which may already be the one wanted.
    if (new URL(page.url()).searchParams.get('tab') !== id) await openSettingsEntry(page, entry);
    return;
  }

  if (!compact) {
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
  await openSettingsEntry(page, name);
}

/** Open a Knowledge subsection, using the compact Select on narrow viewports. */
export async function openKnowledgeSection(page: Page, name: string) {
  const button = page
    .getByRole('navigation', { name: 'Knowledge sections', exact: true })
    .getByRole('button', { name, exact: true });
  // The compact Select stays in the DOM on wide viewports, hidden by CSS.
  const select = page.getByRole('combobox', { name: 'Knowledge section', exact: true });

  await expect(button.or(select).filter({ visible: true }).first()).toBeVisible({
    timeout: 15000,
  });

  if (await button.isVisible()) {
    await button.click();
    return;
  }

  await select.click();
  await page.getByRole('option', { name, exact: true }).click();
}

/** Open a configuration panel using its visible section title. */
export async function openConfigurationSection(page: Page, name: string) {
  await openSettingsEntry(page, name);
}

/** Choose from a shared Select by the option's submitted value, or by its visible label. */
export async function chooseOption(trigger: Locator, choice: string | { label: string }) {
  const options = trigger.page().getByRole('option');
  const option =
    typeof choice === 'string'
      ? trigger.page().locator(`[role="option"][data-value="${choice}"]`)
      : options.filter({ hasText: choice.label });
  // A click before hydration does nothing and a server refresh can close the menu or add
  // the option late, so retry. An open menu hides the rest of the page from role queries,
  // so look for options, not the trigger.
  await expect(async () => {
    if (!(await options.first().isVisible())) await trigger.click({ timeout: 2000 });
    await option.click({ timeout: 2000 });
  }).toPass({ timeout: 20000 });
}
