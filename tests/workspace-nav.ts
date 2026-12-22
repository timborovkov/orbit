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
  'approval rules': (id: string) => agentLinks.abilities(id, 'approvals'),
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

/** Open one of the agent's routines from the page of any of its views. */
export async function openRoutine(page: Page, name: string) {
  const routine = page.getByRole('article', { name, exact: true });
  if (!new URL(page.url()).pathname.endsWith('/abilities')) await openAgentPlace(page, 'abilities');
  const list = page.getByRole('navigation', { name: 'Routines', exact: true });
  const back = page.getByRole('button', { name: 'All routines' });
  await expect(list.or(back).first()).toBeVisible({ timeout: 15000 });
  // A click before hydration does nothing.
  await expect(async () => {
    if (await back.isVisible()) await back.click({ timeout: 2000 });
    await list.getByRole('button', { name: new RegExp(`^${name}`) }).click({ timeout: 2000 });
    await expect(routine).toBeVisible({ timeout: 2000 });
    await expect(page).toHaveURL(/routine=/, { timeout: 2000 });
  }).toPass({ timeout: 20000 });
  return routine;
}

/** Choose how much a routine may do: Off, Only read, Ask me first or By itself. Saves at once. */
export async function chooseMode(routine: Locator, label: string) {
  const mode = routine.getByRole('radio', { name: label, exact: true });
  await expect(mode).toBeEnabled();
  // The input reacts to the click, but shows the answer that was saved.
  await mode.click();
  if (label === 'By itself')
    await routine.page().getByRole('button', { name: 'Let it work by itself' }).click();
  await expect(mode).toBeChecked();
  await expect(mode).toBeEnabled();
}

/** Open the controls of one setting of a routine. */
export async function openSetting(routine: Locator, label: string) {
  await routine.getByRole('button', { name: new RegExp(`^${label}`) }).click();
  const dialog = routine.page().getByRole('dialog', { name: label, exact: true });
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
