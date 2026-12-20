import { and, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import type { BrowserContextOptions } from 'playwright-core';

import { type BrowserSiteId, browserSiteIds, browserSites } from '@/lib/browser/sites';
import { db, type Tx } from '@/lib/db';
import { decryptSecret, encryptSecret } from '@/lib/runtime/secrets';
import {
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

export async function loadBrowserProfile(agentId: string) {
  return (await openBrowserProfile(agentId)).state;
}

function onSiteHost(site: BrowserSiteId, host: string) {
  const bare = host.replace(/^\./, '').toLowerCase();
  return browserSites[site].domains.some(
    (domain) => bare === domain || bare.endsWith('.' + domain),
  );
}

function withoutSite(state: BrowserStorageState, site: BrowserSiteId): BrowserStorageState {
  return {
    cookies: (state.cookies ?? []).filter(({ domain }) => !onSiteHost(site, domain)),
    origins: (state.origins ?? []).filter(({ origin }) => {
      const host = URL.parse(origin)?.hostname;
      return !host || !onSiteHost(site, host);
    }),
  };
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
    const [row] = await tx
      .select({ siteResets: browserProfiles.siteResets })
      .from(browserProfiles)
      .where(eq(browserProfiles.agentId, agentId))
      .for('update');
    let kept = state;
    if (since !== undefined && row)
      for (const site of browserSiteIds)
        if ((row.siteResets[site] ?? 0) > since) kept = withoutSite(kept, site);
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
export async function forgetSiteInProfile(tx: Tx, agentId: string, site: BrowserSiteId) {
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

export async function loadBrowserAccount(agentId: string, site: BrowserSiteId) {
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

export async function setBrowserAccountStatus(
  accountId: string,
  status: BrowserAccountStatus,
  detail: string | null,
) {
  await db()
    .update(browserAccounts)
    .set({ status, statusDetail: detail?.slice(0, 500) ?? null, checkedAt: new Date() })
    .where(eq(browserAccounts.id, accountId));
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
const BROWSER_SCREENSHOT_RETENTION_DAYS = 14;

export async function pruneBrowserScreenshots(limit = 100) {
  const old = await db()
    .select({ id: browserSteps.id, key: browserSteps.screenshotKey })
    .from(browserSteps)
    .where(
      and(
        isNotNull(browserSteps.screenshotKey),
        lt(
          browserSteps.createdAt,
          sql`now() - make_interval(days => ${BROWSER_SCREENSHOT_RETENTION_DAYS})`,
        ),
      ),
    )
    .limit(limit);
  if (!old.length) return 0;
  if (storageConfigured())
    await Promise.all(old.map(({ key }) => deleteObject(key!).catch(() => undefined)));
  await db()
    .update(browserSteps)
    .set({ screenshotKey: null })
    .where(
      inArray(
        browserSteps.id,
        old.map(({ id }) => id),
      ),
    );
  return old.length;
}
