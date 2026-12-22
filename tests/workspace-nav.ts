import { expect, type Locator, type Page } from '@playwright/test';

// Views that share an area only render their tab while that area is open.
const areaViews: Record<string, string[]> = {
  Inbox: ['Approvals', 'X Reply Review', 'Email', 'X DMs'],
  Activity: ['History', 'Follow-ups', 'Following', 'Browser'],
  Knowledge: ['Memory'],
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

  // The page header opens this one, so it is not in the navigation.
  if (name === 'Try it out') {
    const heading = page.getByRole('heading', { name, level: 2, exact: true });
    // A click before hydration loads the page, one after it only switches the view.
    if (!(await heading.isVisible()))
      await page.getByRole('link', { name, exact: true }).first().click({ timeout: 15000 });
    await expect(heading).toBeVisible({ timeout: 15000 });
    return;
  }

  const compact = await page.evaluate(() => matchMedia('(max-width: 600px)').matches);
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
      // An area with a single view has no second row.
      if (pattern.test(areaViews[area][0]) && (await tab.count()) === 0) return;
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

/** Open a page under Channels, whose names repeat views of other areas. */
export async function openChannel(page: Page, name: 'Email' | 'X' | 'Browser') {
  const tab = { Email: 'email-channel', X: 'x-channel', Browser: 'browser-settings' }[name];
  const url = new URL(page.url());
  await page.goto(`${url.pathname}?tab=${tab}`);
  await expect(page.getByRole('heading', { name, level: 2, exact: true })).toBeVisible();
}

/** One activity on a channel page. Opens it when it is closed. */
export async function openActivity(page: Page, name: string) {
  const activity = page.getByRole('region', { name, exact: true });
  const disclosure = activity.locator(':scope > details');
  await expect(disclosure).toBeVisible();
  if (!(await disclosure.evaluate((element: HTMLDetailsElement) => element.open)))
    await disclosure.locator(':scope > summary').click();
  await expect(activity.locator('.activity-body')).toBeVisible();
  return activity;
}

/** Choose what an agent does with one activity: Off, Only read, Ask me first or By itself. */
export async function chooseActivity(activity: Locator, label: string) {
  await activity.getByRole('radio', { name: new RegExp(`^${label}`) }).check();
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
