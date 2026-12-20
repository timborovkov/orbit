import { and, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import type { BrowserContextOptions } from 'playwright-core';

import type { BrowserSiteId } from '@/lib/browser/sites';
import { db } from '@/lib/db';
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

export async function loadBrowserProfile(agentId: string) {
  const [row] = await db()
    .select({ encryptedState: browserProfiles.encryptedState })
    .from(browserProfiles)
    .where(eq(browserProfiles.agentId, agentId));
  if (!row) return undefined;
  try {
    return JSON.parse(
      decryptSecret(browserSecretSubject.profile(agentId), row.encryptedState),
    ) as BrowserStorageState;
  } catch {
    // A profile that cannot be read is treated as logged out; the agent logs in again.
    return undefined;
  }
}

export async function saveBrowserProfile(agentId: string, state: BrowserStorageState) {
  const encryptedState = encryptSecret(
    browserSecretSubject.profile(agentId),
    JSON.stringify(state),
  );
  await db()
    .insert(browserProfiles)
    .values({ agentId, encryptedState })
    .onConflictDoUpdate({
      target: browserProfiles.agentId,
      set: { encryptedState, updatedAt: new Date() },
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

export async function currentBrowserLease(agentId: string) {
  const [row] = await db()
    .select()
    .from(browserLeases)
    .where(and(eq(browserLeases.agentId, agentId), sql`${browserLeases.expiresAt} > now()`));
  return row;
}

/** Screenshots are evidence for review, not an archive. Step rows stay; their images go. */
export const BROWSER_SCREENSHOT_RETENTION_DAYS = 14;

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
