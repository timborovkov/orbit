import 'server-only';

import { cache } from 'react';

import { and, desc, eq } from 'drizzle-orm';

import { requireAdmin } from '@/lib/auth';
import { browserSiteIds, browserSites, isBrowserSite } from '@/lib/browser/sites';
import { db } from '@/lib/db';
import { env } from '@/lib/env';
import { agentBrowserSites, agents, browserAccounts, browserSteps } from '@/lib/schema';
import { getObject, storageConfigured } from '@/lib/storage/objects';

/**
 * Accounts without secrets, recent steps, and whether live view can reach the worker.
 * Cached per request: the Browser settings and activity views both render on the agent page.
 */
export const getBrowserWorkspace = cache(async (agentId: string) => {
  await requireAdmin();
  const [accounts, steps, [agent], added] = await Promise.all([
    db()
      .select({
        id: browserAccounts.id,
        site: browserAccounts.site,
        username: browserAccounts.username,
        handle: browserAccounts.handle,
        hasPassword: browserAccounts.encryptedPassword,
        hasTotp: browserAccounts.encryptedTotpSecret,
        disclosed: browserAccounts.automationDisclosed,
        status: browserAccounts.status,
        statusDetail: browserAccounts.statusDetail,
        checkedAt: browserAccounts.checkedAt,
      })
      .from(browserAccounts)
      .where(eq(browserAccounts.agentId, agentId)),
    db()
      .select({
        id: browserSteps.id,
        sessionId: browserSteps.sessionId,
        site: browserSteps.site,
        purpose: browserSteps.purpose,
        step: browserSteps.step,
        action: browserSteps.action,
        url: browserSteps.url,
        hasScreenshot: browserSteps.screenshotKey,
        runId: browserSteps.runId,
        createdAt: browserSteps.createdAt,
      })
      .from(browserSteps)
      .where(eq(browserSteps.agentId, agentId))
      .orderBy(desc(browserSteps.createdAt))
      .limit(40),
    db()
      .select({ enabledTools: agents.enabledTools, openWeb: agents.browserOpenWeb })
      .from(agents)
      .where(eq(agents.id, agentId)),
    db()
      .select({
        domain: agentBrowserSites.domain,
        homeUrl: agentBrowserSites.homeUrl,
        loginUrl: agentBrowserSites.loginUrl,
        writeMode: agentBrowserSites.writeMode,
        writesPerHour: agentBrowserSites.writesPerHour,
      })
      .from(agentBrowserSites)
      .where(eq(agentBrowserSites.agentId, agentId))
      .orderBy(agentBrowserSites.domain),
  ]);
  const withSecrets = (account: (typeof accounts)[number] | undefined) =>
    account && {
      ...account,
      hasPassword: Boolean(account.hasPassword),
      hasTotp: Boolean(account.hasTotp),
    };
  const siteLabel = (site: string) => (isBrowserSite(site) ? browserSites[site].label : site);
  return {
    browsingEnabled: Boolean(agent?.enabledTools.includes('browser.task')),
    actingEnabled: Boolean(agent?.enabledTools.includes('browser.submit')),
    sites: browserSiteIds.map((site) => {
      const account = accounts.find((entry) => entry.site === site);
      return {
        site,
        label: browserSites[site].label,
        automationLabelHelp: browserSites[site].automationLabelHelp,
        account: withSecrets(account),
      };
    }),
    addedSites: added.map((site) => ({
      ...site,
      account: withSecrets(accounts.find((entry) => entry.site === site.domain)),
    })),
    /** Sites whose log-in stopped at a check only an administrator can pass. */
    waiting: accounts
      .filter((account) => account.status === 'challenge')
      .map((account) => siteLabel(account.site)),
    /** Sites the agent could not sign in to, usually because of a wrong or missing log-in. */
    signInFailed: accounts
      .filter((account) => account.status === 'needs_login')
      .map((account) => siteLabel(account.site)),
    /** Sites Orbit no longer logs in to, because the stored password did not work. */
    signInPaused: accounts
      .filter((account) => account.status === 'rejected')
      .map((account) => siteLabel(account.site)),
    /** Why sites refused the agent's browser, in the words saved with the account. */
    refusals: accounts
      .filter((account) => account.status === 'failed')
      .map(
        (account) =>
          account.statusDetail ?? `${siteLabel(account.site)} refused the agent’s browser.`,
      ),
    openWeb: Boolean(agent?.openWeb),
    steps: steps.map((step) => ({ ...step, hasScreenshot: Boolean(step.hasScreenshot) })),
    liveConfigured: Boolean(env().WORKER_INTERNAL_URL && env().ORBIT_ENCRYPTION_KEY),
    storageReady: storageConfigured(),
  };
});

/** A step's screenshot for an authenticated route handler. */
export async function browserStepScreenshot(agentId: string, stepId: string) {
  const [step] = await db()
    .select({ key: browserSteps.screenshotKey })
    .from(browserSteps)
    .where(and(eq(browserSteps.agentId, agentId), eq(browserSteps.id, stepId)));
  if (!step?.key || !storageConfigured()) return undefined;
  return (await getObject(step.key))?.body;
}
