import { expect, type Locator, type Page } from '@playwright/test';

import { agentLinks } from '../apps/web/src/lib/agent-links';

const places = {
  today: (id: string) => agentLinks.today(id),
  'needs you': (id: string) => agentLinks.today(id, 'needs-you'),
  activity: (id: string) => agentLinks.activity(id),
  history: agentLinks.history,
  following: (id: string) => agentLinks.following(id),
  sent: (id: string) => agentLinks.sent(id),
  conversations: (id: string) => agentLinks.conversations(id),
  brief: (id: string) => agentLinks.brief(id),
  knowledge: (id: string) => agentLinks.brief(id, 'knowledge'),
  skills: (id: string) => agentLinks.brief(id, 'skills'),
  memory: (id: string) => agentLinks.memory(id),
  abilities: (id: string) => agentLinks.abilities(id),
  x: (id: string) => agentLinks.abilities(id, 'x'),
  email: (id: string) => agentLinks.abilities(id, 'email'),
  browser: (id: string) => agentLinks.abilities(id, 'browser'),
  research: (id: string) => agentLinks.abilities(id, 'research'),
  people: (id: string) => agentLinks.abilities(id, 'people'),
  'connected tools': (id: string) => agentLinks.abilities(id, 'tools'),
  lookups: (id: string) => agentLinks.abilities(id, 'lookups'),
  settings: (id: string) => agentLinks.settings(id),
  spending: (id: string) => agentLinks.settings(id, 'spending'),
  model: (id: string) => agentLinks.settings(id, 'model'),
  'try it out': agentLinks.tryOut,
};
export type AgentPlace = keyof typeof places;

/** Go to a page of the agent that is open, or to one group on it. */
export async function openAgentPlace(page: Page, place: AgentPlace) {
  await page.waitForURL(/\/agents\/[^/?]+/);
  const id = /^\/agents\/([^/]+)/.exec(new URL(page.url()).pathname)?.[1];
  if (!id) throw new Error(`No agent is open at ${page.url()}`);
  // A click before hydration does nothing.
  await page.goto(places[place](id), { waitUntil: 'networkidle' });
  await expect(page.getByRole('navigation', { name: 'Agent', exact: true })).toBeVisible();
}

/** The dialog for a new agent, as the navigation opens it from every page. */
export async function openNewAgent(page: Page) {
  // Leaving while signing in would cancel it.
  await page.waitForURL((url) => url.pathname !== '/login');
  await page.goto('/agents?new=1');
  await expect(page.getByRole('dialog')).toBeVisible();
}

/** Choose light or dark in the account menu, which phones have inside the menu. */
export async function chooseTheme(page: Page, label: string) {
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  const account = page.getByRole('button', { name: /^Account/ });
  await expect(menu.or(account).filter({ visible: true }).first()).toBeVisible();
  const phone = await menu.isVisible();
  if (phone) await menu.click();
  await account.click();
  await page.getByRole('menuitemradio', { name: label, exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', label.toLowerCase());
  await page.keyboard.press('Escape');
  if (phone) await page.keyboard.press('Escape');
}

/**
 * One ability of the agent: its row, and its panel once that is open. A place that was never set
 * up shows its rows first.
 */
export async function openRoutine(page: Page, name: string) {
  if (!new URL(page.url()).pathname.endsWith('/abilities')) await openAgentPlace(page, 'abilities');
  await closePanel(page);
  const ability = page.locator(`[data-ability="${name}"]`);
  // A click before hydration does nothing.
  await expect(async () => {
    await expect(page.locator('.abilities [data-ability], .ability-unused').first()).toBeVisible();
    for (const setUp of await page.getByRole('button', { name: /^Set up / }).all()) {
      if (await ability.count()) break;
      await setUp.click({ timeout: 2000 });
    }
    await expect(ability.first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20000 });
  return ability;
}

/** Everything behind the row: how it works, what comes next and what it did. */
export async function openPanel(ability: Locator) {
  const page = ability.page();
  const name = await ability.first().getAttribute('data-ability');
  const panel = page.getByRole('dialog', { name: name!, exact: true });
  await expect(async () => {
    if (!(await panel.isVisible()))
      await ability.locator('button.ability-open').click({ timeout: 2000 });
    await expect(panel).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20000 });
  return panel;
}

export async function closePanel(page: Page) {
  const panel = page.getByRole('dialog');
  // A panel in the address opens once the page is hydrated.
  if (new URL(page.url()).searchParams.has('routine')) await expect(panel).toBeVisible();
  if (!(await panel.count())) return;
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
}

/** Choose how much it may do: Off, Only read, Ask me first or By itself. Saves at once. */
export async function chooseMode(ability: Locator, label: string) {
  await closePanel(ability.page());
  const mode = ability.getByRole('radio', { name: label, exact: true });
  await expect(mode).toBeEnabled();
  // The input reacts to the click, but shows the answer that was saved.
  await mode.click();
  if (label === 'By itself')
    await ability.page().getByRole('button', { name: 'Let it work by itself' }).click();
  await expect(mode).toBeChecked();
  await expect(mode).toBeEnabled();
}

/** Open the controls of one setting, on a page or in the panel of an ability. */
export async function openSetting(place: Locator, label: string) {
  const ability = (await place.first().getAttribute('data-ability')) !== null;
  const panel = ability ? await openPanel(place) : place;
  const setting = panel.getByRole('button', { name: new RegExp(`^${label}`) });
  if (ability && !(await setting.isVisible()))
    await panel.getByText('More options', { exact: true }).click();
  await setting.click();
  const dialog = place.page().getByRole('dialog', { name: label, exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function saveSetting(dialog: Locator) {
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** Open the editor of one written text of a brief or a template, and return its field. */
export async function editText(page: Page, label: string) {
  await page.getByRole('button', { name: `Edit ${label}`, exact: true }).click();
  const text = page.getByRole('textbox', { name: label, exact: true });
  await expect(text).toBeEditable();
  return text;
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
