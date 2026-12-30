import { and, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import type { BrowserContextOptions } from 'playwright-core';

import {
  addedSiteRules,
  browserSiteIds,
  type BrowserSiteKey,
  type BrowserSiteRules,
  builtInSiteRules,
  isBrowserSite,
  OPEN_WEB,
  openWebRules,
} from '@/lib/browser/sites';
import { db, type Tx } from '@/lib/db';
import { decryptSecret, encryptSecret } from '@/lib/runtime/secrets';
import {
  agentBrowserSites,
  agents,
  browserAccounts,
  type BrowserAccountStatus,
  browserLeases,
  browserProfiles,
  type BrowserPurpose,
  browserSteps,
} from '@/lib/schema';
import { deleteObject, storageConfigured } from '@/lib/storage/objects';

/** Playwright's saved browser state: cookies and per-origin storage. */
export type BrowserStorageState = Exclude<
  NonNullable<BrowserContextOptions['storageState']>,
  string
>;

export const browserSecretSubject = {
  profile: (agentId: string) => `browser-profile:${agentId}`,
  password: (accountId: string) => `browser-password:${accountId}`,
  totp: (accountId: string) => `browser-totp:${accountId}`,
};

function readProfile(agentId: string, encryptedState: string) {
  try {
    return JSON.parse(
      decryptSecret(browserSecretSubject.profile(agentId), encryptedState),
    ) as BrowserStorageState;
  } catch {
    // A profile that cannot be read is treated as logged out; the agent logs in again.
    return undefined;
  }
}

/** The saved profile, and the generation a session must pass back when it saves. */
export async function openBrowserProfile(agentId: string) {
  const [row] = await db()
    .select({
      encryptedState: browserProfiles.encryptedState,
      generation: browserProfiles.generation,
    })
    .from(browserProfiles)
    .where(eq(browserProfiles.agentId, agentId));
  return {
    state: row ? readProfile(agentId, row.encryptedState) : undefined,
    generation: row?.generation ?? 0,
  };
}

/** The agent's sites: the built-in ones, the domains an administrator added, and open web. */
export async function loadAgentBrowserSites(
  agentId: string,
  tx: Tx | ReturnType<typeof db> = db(),
) {
  const [rows, [agent]] = await Promise.all([
    tx.select().from(agentBrowserSites).where(eq(agentBrowserSites.agentId, agentId)),
    tx.select({ openWeb: agents.browserOpenWeb }).from(agents).where(eq(agents.id, agentId)),
  ]);
  return {
    builtIn: browserSiteIds.map(builtInSiteRules),
    added: rows.map(addedSiteRules),
    openWeb: Boolean(agent?.openWeb),
  };
}

/** The rules for one of the agent's sites, or null when the agent cannot use it. */
export async function resolveBrowserSite(
  agentId: string,
  key: BrowserSiteKey,
): Promise<BrowserSiteRules | null> {
  if (isBrowserSite(key)) return builtInSiteRules(key);
  const sites = await loadAgentBrowserSites(agentId);
  if (key === OPEN_WEB) return sites.openWeb ? openWebRules : null;
  return sites.added.find((site) => site.key === key) ?? null;
}

function domainsOf(key: BrowserSiteKey) {
  return isBrowserSite(key) ? builtInSiteRules(key).domains : [key];
}

/**
 * Whether a cookie or origin belongs to one of the domains: on it, below it, or a cookie set on
 * the domain it belongs to, such as `.example.com` for forum.example.com. Browsers refuse
 * cookies on public suffixes, so a parent is always a real site's domain.
 */
function onDomains(domains: readonly string[], host: string, parents = true) {
  const bare = host.replace(/^\./, '').toLowerCase();
  return domains.some(
    (domain) =>
      bare === domain || bare.endsWith('.' + domain) || (parents && domain.endsWith('.' + bare)),
  );
}

function filterState(
  state: BrowserStorageState,
  keep: (host: string) => boolean,
): BrowserStorageState {
  return {
    cookies: (state.cookies ?? []).filter(({ domain }) => keep(domain)),
    origins: (state.origins ?? []).filter(({ origin }) => {
      const host = URL.parse(origin)?.hostname;
      return Boolean(host) && keep(host!);
    }),
  };
}

function withoutSite(state: BrowserStorageState, key: BrowserSiteKey): BrowserStorageState {
  const domains = domainsOf(key);
  // A parent domain's cookies may be another site's sign-in too, so only the site's own go.
  return filterState(state, (host) => !onDomains(domains, host, false));
}

/**
 * Save a session's profile. `since` is the generation the session opened with: a site whose
 * account was removed after that is left signed out instead of restored from the session.
 */
export async function saveBrowserProfile(
  agentId: string,
  state: BrowserStorageState,
  since?: number,
) {
  await db().transaction(async (tx) => {
    const [[row], sites] = await Promise.all([
      tx
        .select({ siteResets: browserProfiles.siteResets })
        .from(browserProfiles)
        .where(eq(browserProfiles.agentId, agentId))
        .for('update'),
      loadAgentBrowserSites(agentId, tx),
    ]);
    // Only the agent's own sites keep cookies: pages read on the open web leave nothing behind.
    const domains = [...sites.builtIn, ...sites.added].flatMap((site) => site.domains);
    let kept = filterState(state, (host) => onDomains(domains, host));
    if (since !== undefined && row)
      for (const [site, reset] of Object.entries(row.siteResets))
        if ((reset ?? 0) > since) kept = withoutSite(kept, site);
    const encryptedState = encryptSecret(
      browserSecretSubject.profile(agentId),
      JSON.stringify(kept),
    );
    await tx
      .insert(browserProfiles)
      .values({ agentId, encryptedState })
      .onConflictDoUpdate({
        target: browserProfiles.agentId,
        set: { encryptedState, updatedAt: new Date() },
      });
  });
}

/**
 * Sign the agent out of one site. The saved profile holds every site's cookies, so changing one
 * account must not log the agent out of the others. An open session may still hold the site's
 * cookies; the recorded reset keeps it from saving them back.
 */
export async function forgetSiteInProfile(tx: Tx, agentId: string, site: BrowserSiteKey) {
  const [row] = await tx
    .select({
      encryptedState: browserProfiles.encryptedState,
      generation: browserProfiles.generation,
      siteResets: browserProfiles.siteResets,
    })
    .from(browserProfiles)
    .where(eq(browserProfiles.agentId, agentId))
    .for('update');
  const generation = (row?.generation ?? 0) + 1;
  const state = row ? readProfile(agentId, row.encryptedState) : undefined;
  const encryptedState = encryptSecret(
    browserSecretSubject.profile(agentId),
    JSON.stringify(state ? withoutSite(state, site) : { cookies: [], origins: [] }),
  );
  const siteResets = { ...row?.siteResets, [site]: generation };
  await tx
    .insert(browserProfiles)
    .values({ agentId, encryptedState, generation, siteResets })
    .onConflictDoUpdate({
      target: browserProfiles.agentId,
      set: { encryptedState, generation, siteResets, updatedAt: new Date() },
    });
}

export async function loadBrowserAccounts(agentId: string) {
  return db()
    .select({ site: browserAccounts.site })
    .from(browserAccounts)
    .where(eq(browserAccounts.agentId, agentId));
}

export async function loadBrowserAccount(agentId: string, site: BrowserSiteKey) {
  const [row] = await db()
    .select()
    .from(browserAccounts)
    .where(and(eq(browserAccounts.agentId, agentId), eq(browserAccounts.site, site)));
  return row;
}

export type BrowserAccount = NonNullable<Awaited<ReturnType<typeof loadBrowserAccount>>>;

export function accountPassword(account: BrowserAccount) {
  return decryptSecret(browserSecretSubject.password(account.id), account.encryptedPassword);
}

export function accountTotpSecret(account: BrowserAccount) {
  return account.encryptedTotpSecret
    ? decryptSecret(browserSecretSubject.totp(account.id), account.encryptedTotpSecret)
    : null;
}

/**
 * Save what a visit found. It says nothing about a log-in an administrator changed meanwhile, so
 * an attempt with the old password never holds back the new one.
 */
export async function setBrowserAccountStatus(
  account: BrowserAccount,
  status: BrowserAccountStatus,
  detail: string | null,
) {
  await db()
    .update(browserAccounts)
    .set({ status, statusDetail: detail?.slice(0, 500) ?? null, checkedAt: new Date() })
    .where(
      and(
        eq(browserAccounts.id, account.id),
        eq(browserAccounts.username, account.username),
        eq(browserAccounts.handle, account.handle),
        eq(browserAccounts.encryptedPassword, account.encryptedPassword),
        sql`${browserAccounts.encryptedTotpSecret} is not distinct from ${account.encryptedTotpSecret}`,
      ),
    );
}

const leaseMs = 90_000;

async function tryLease(agentId: string, purpose: BrowserPurpose, holder: string) {
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + leaseMs);
  const [row] = await db()
    .insert(browserLeases)
    .values({ agentId, sessionId, purpose, holder, expiresAt })
    .onConflictDoUpdate({
      target: browserLeases.agentId,
      set: { sessionId, purpose, holder, expiresAt, acquiredAt: new Date() },
      setWhere: sql`${browserLeases.expiresAt} < now()`,
    })
    .returning({ sessionId: browserLeases.sessionId });
  return row?.sessionId === sessionId ? sessionId : null;
}

/**
 * Wait for the agent's single browser session. Overlapping work waits here instead of loading
 * the same profile twice and overwriting the other session's log-ins.
 */
export async function acquireBrowserLease(
  agentId: string,
  purpose: BrowserPurpose,
  holder: string,
  signal: AbortSignal,
  waitMs = 60_000,
) {
  const until = Date.now() + waitMs;
  for (;;) {
    signal.throwIfAborted();
    const sessionId = await tryLease(agentId, purpose, holder);
    if (sessionId) return sessionId;
    if (Date.now() >= until) return null;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

export async function renewBrowserLease(agentId: string, sessionId: string) {
  const rows = await db()
    .update(browserLeases)
    .set({ expiresAt: new Date(Date.now() + leaseMs) })
    .where(and(eq(browserLeases.agentId, agentId), eq(browserLeases.sessionId, sessionId)))
    .returning({ agentId: browserLeases.agentId });
  return rows.length > 0;
}

export async function releaseBrowserLease(agentId: string, sessionId: string) {
  await db()
    .delete(browserLeases)
    .where(and(eq(browserLeases.agentId, agentId), eq(browserLeases.sessionId, sessionId)));
}

/** Screenshots are evidence for review, not an archive. Step rows stay; their images go. */
function screenshotRetentionDays() {
  const days = Number(process.env.BROWSER_SCREENSHOT_RETENTION_DAYS?.trim() || 14);
  return Number.isInteger(days) && days >= 1 && days <= 3650 ? days : 14;
}

export async function pruneBrowserScreenshots(limit = 100) {
  const old = await db()
    .select({ id: browserSteps.id, key: browserSteps.screenshotKey })
    .from(browserSteps)
    .where(
      and(
        isNotNull(browserSteps.screenshotKey),
        lt(
          browserSteps.createdAt,
          sql`now() - make_interval(days => ${screenshotRetentionDays()})`,
        ),
      ),
    )
    .limit(limit);
  if (!old.length) return 0;
  // A row keeps its key until the object is gone, so a failed delete is tried again.
  const removed = storageConfigured()
    ? (
        await Promise.all(
          old.map(({ id, key }) =>
            deleteObject(key!).then(
              () => [id],
              () => [],
            ),
          ),
        )
      ).flat()
    : old.map(({ id }) => id);
  if (!removed.length) return 0;
  await db()
    .update(browserSteps)
    .set({ screenshotKey: null })
    .where(inArray(browserSteps.id, removed));
  return removed.length;
}
