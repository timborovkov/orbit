import 'server-only';

import { randomUUID } from 'node:crypto';

import { and, eq } from 'drizzle-orm';

import {
  addedSiteDomain,
  type BrowserSiteKey,
  browserSites,
  type BrowserWriteMode,
  domainsOverlap,
  isBrowserSite,
} from '@/lib/browser/sites';
import { db, type Tx } from '@/lib/db';
import { browserSecretSubject, forgetSiteInProfile } from '@/lib/runtime/browser/store';
import { encryptSecret } from '@/lib/runtime/secrets';
import { agentBrowserSites, agents, audit, browserAccounts } from '@/lib/schema';

const siteLabel = (site: BrowserSiteKey) => (isBrowserSite(site) ? browserSites[site].label : site);

/** A built-in site, or one the administrator added to this agent. */
async function hasSite(tx: Tx, agentId: string, site: BrowserSiteKey) {
  if (isBrowserSite(site)) return true;
  const [row] = await tx
    .select({ id: agentBrowserSites.id })
    .from(agentBrowserSites)
    .where(and(eq(agentBrowserSites.agentId, agentId), eq(agentBrowserSites.domain, site)));
  return Boolean(row);
}

export type BrowserAccountInput = {
  agentId: string;
  site: BrowserSiteKey;
  username: string;
  /** Public handle without @ or u/, used to recognise the agent's own and other agents' content. */
  handle: string;
  password?: string;
  /** Base32 secret or otpauth URI; empty keeps the stored one. */
  totpSecret?: string;
  removeTotp: boolean;
  disclosed: boolean;
};

export async function saveBrowserAccount(actor: string, input: BrowserAccountInput) {
  return db().transaction(async (tx) => {
    const [agent] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.id, input.agentId));
    if (!agent) return { error: 'Agent unavailable.' };
    if (!(await hasSite(tx, input.agentId, input.site))) return { error: 'Add the site first.' };
    const [current] = await tx
      .select()
      .from(browserAccounts)
      .where(and(eq(browserAccounts.agentId, input.agentId), eq(browserAccounts.site, input.site)))
      .for('update');
    if (!current && !input.password) return { error: 'Enter the account password.' };
    const id = current?.id ?? randomUUID();
    const changedLogin =
      !current ||
      current.username !== input.username ||
      Boolean(input.password || input.totpSecret) ||
      // A wrong handle can hide a log-in that worked.
      (current.status === 'rejected' && current.handle !== input.handle) ||
      (input.removeTotp && Boolean(current.encryptedTotpSecret));
    const values = {
      username: input.username,
      handle: input.handle,
      automationDisclosed: input.disclosed,
      updatedAt: new Date(),
      ...(input.password && {
        encryptedPassword: encryptSecret(browserSecretSubject.password(id), input.password),
      }),
      ...(input.totpSecret
        ? { encryptedTotpSecret: encryptSecret(browserSecretSubject.totp(id), input.totpSecret) }
        : input.removeTotp
          ? { encryptedTotpSecret: null }
          : {}),
      ...(changedLogin && { status: 'unknown' as const, statusDetail: null }),
    };
    if (current) await tx.update(browserAccounts).set(values).where(eq(browserAccounts.id, id));
    else
      await tx.insert(browserAccounts).values({
        id,
        agentId: input.agentId,
        site: input.site,
        encryptedPassword: values.encryptedPassword!,
        ...values,
      });
    // That site's saved cookies belong to the previous account.
    if (current && current.username !== input.username)
      await forgetSiteInProfile(tx, input.agentId, input.site);
    await tx.insert(audit).values({
      actor,
      action: `${current ? 'Updated' : 'Added'} ${siteLabel(input.site)} browser account for agent ${input.agentId}`,
    });
    return { message: `${siteLabel(input.site)} account saved.` };
  });
}

export async function removeBrowserAccount(actor: string, agentId: string, site: BrowserSiteKey) {
  return db().transaction(async (tx) => {
    const removed = await tx
      .delete(browserAccounts)
      .where(and(eq(browserAccounts.agentId, agentId), eq(browserAccounts.site, site)))
      .returning({ id: browserAccounts.id });
    if (!removed.length) return { error: 'This account was already removed.' };
    await forgetSiteInProfile(tx, agentId, site);
    await tx.insert(audit).values({
      actor,
      action: `Removed ${siteLabel(site)} browser account for agent ${agentId}`,
    });
    return { message: `${siteLabel(site)} account removed.` };
  });
}

export type BrowserSiteInput = {
  agentId: string;
  /** A domain or URL; stored as the bare domain. */
  domain: string;
  /** Empty means the site's own front page. What is left out stays as it was saved. */
  homeUrl?: string;
  loginUrl?: string;
  writeMode?: BrowserWriteMode;
  writesPerHour?: number;
  /** The site is new. Without this a site that was removed meanwhile is not brought back. */
  add: boolean;
};

/** An https page on the site, or the error to show. */
function sitePage(domain: string, value: string | undefined, name: string) {
  if (!value) return { url: null };
  const url = URL.parse(value.trim());
  const host = url?.hostname.toLowerCase();
  if (
    !url ||
    url.protocol !== 'https:' ||
    !host ||
    (host !== domain && !host.endsWith('.' + domain))
  )
    return { error: `The ${name} must be an https page on ${domain}.` };
  return { url: url.href };
}

/** Add a site to an agent, or change an added site's pages and write mode. */
export async function saveBrowserSite(actor: string, input: BrowserSiteInput) {
  const parsed = addedSiteDomain(input.domain);
  if ('error' in parsed) return parsed;
  const { domain } = parsed;
  const home = sitePage(domain, input.homeUrl, 'home page');
  if ('error' in home) return home;
  const login = sitePage(domain, input.loginUrl, 'log-in page');
  if ('error' in login) return login;
  return db().transaction(async (tx) => {
    const [agent] = await tx
      .select({ id: agents.id })
      .from(agents)
      .where(eq(agents.id, input.agentId))
      .for('update');
    if (!agent) return { error: 'Agent unavailable.' };
    const existing = await tx
      .select()
      .from(agentBrowserSites)
      .where(eq(agentBrowserSites.agentId, input.agentId));
    const saved = existing.find((site) => site.domain === domain);
    if (!saved && !input.add) return { error: 'This site was already removed.' };
    const overlap = existing.find(
      (site) => site.domain !== domain && domainsOverlap(site.domain, domain),
    );
    if (overlap) return { error: `${overlap.domain} already covers ${domain}.` };
    const values = {
      homeUrl:
        saved && input.homeUrl === undefined ? saved.homeUrl : (home.url ?? `https://${domain}/`),
      loginUrl: saved && input.loginUrl === undefined ? saved.loginUrl : login.url,
      writeMode: input.writeMode ?? saved?.writeMode ?? 'read',
      writesPerHour: input.writesPerHour ?? saved?.writesPerHour ?? 10,
      updatedAt: new Date(),
    };
    // A wrong page can be why the log-in failed.
    if (saved && (saved.homeUrl !== values.homeUrl || saved.loginUrl !== values.loginUrl))
      await tx
        .update(browserAccounts)
        .set({ status: 'unknown', statusDetail: null })
        .where(
          and(
            eq(browserAccounts.agentId, input.agentId),
            eq(browserAccounts.site, domain),
            eq(browserAccounts.status, 'rejected'),
          ),
        );
    await tx
      .insert(agentBrowserSites)
      .values({ agentId: input.agentId, domain, ...values })
      .onConflictDoUpdate({
        target: [agentBrowserSites.agentId, agentBrowserSites.domain],
        set: values,
      });
    await tx.insert(audit).values({
      actor,
      action: `${saved ? 'Updated' : 'Added'} browser site ${domain} (${values.writeMode}, ${values.writesPerHour} writes per hour) for agent ${input.agentId}`,
    });
    return { message: `${domain} ${saved ? 'saved' : 'added'}.` };
  });
}

/** Remove an added site with its account and saved sign-in. */
export async function removeBrowserSite(actor: string, agentId: string, domain: string) {
  return db().transaction(async (tx) => {
    const removed = await tx
      .delete(agentBrowserSites)
      .where(and(eq(agentBrowserSites.agentId, agentId), eq(agentBrowserSites.domain, domain)))
      .returning({ id: agentBrowserSites.id });
    if (!removed.length) return { error: 'This site was already removed.' };
    await tx
      .delete(browserAccounts)
      .where(and(eq(browserAccounts.agentId, agentId), eq(browserAccounts.site, domain)));
    await forgetSiteInProfile(tx, agentId, domain);
    await tx.insert(audit).values({
      actor,
      action: `Removed browser site ${domain} for agent ${agentId}`,
    });
    return { message: `${domain} removed.` };
  });
}

/** Whether the agent may read any public page, without logging in or writing. */
export async function setBrowserOpenWeb(actor: string, agentId: string, enabled: boolean) {
  return db().transaction(async (tx) => {
    const updated = await tx
      .update(agents)
      .set({ browserOpenWeb: enabled })
      .where(eq(agents.id, agentId))
      .returning({ id: agents.id });
    if (!updated.length) return { error: 'Agent unavailable.' };
    await tx.insert(audit).values({
      actor,
      action: `${enabled ? 'Allowed' : 'Stopped'} reading the open web for agent ${agentId}`,
    });
    return { message: enabled ? 'The agent may read public sites.' : 'Open web reading is off.' };
  });
}
