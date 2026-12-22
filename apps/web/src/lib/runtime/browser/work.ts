import { desc, eq } from 'drizzle-orm';

import { type BrowserSiteKey, normalizeHandle, OPEN_WEB } from '@/lib/browser/sites';
import type { BrowserSubmitPlan } from '@/lib/browser/submit';
export { BROWSER_SUBMIT } from '@/lib/browser/submit';
import { BudgetError } from '@/lib/budgets';
import { db } from '@/lib/db';
import { reserveRequestQuota } from '@/lib/policy/gateway';
import { activeConfiguration } from '@/lib/runtime/active-configuration';
import { looksLoggedIn, runBrowserAgent } from '@/lib/runtime/browser/agent';
import { browserBudget } from '@/lib/runtime/browser/budget';
import {
  BrowserBusyError,
  BrowserPageError,
  BrowserSession,
  BrowserSessionError,
  type ObservedSitePost,
} from '@/lib/runtime/browser/session';
import {
  loadBrowserAccount,
  resolveBrowserSite,
  setBrowserAccountStatus,
} from '@/lib/runtime/browser/store';
import { configSchema } from '@/lib/runtime/config';
import { resolveModelProfile } from '@/lib/runtime/model-profiles';
import { quoteOpenRouter } from '@/lib/runtime/openrouter';
import { resolveOpenRouterApiKey } from '@/lib/runtime/openrouter-key';
import { type BrowserAccountStatus, configurations, credentials, sourceEvents } from '@/lib/schema';

export const BROWSER_PROVIDER = 'browser';
export const BROWSER_TASK = 'browser.task';

export type BrowserWorkOutcome = {
  status: 'done' | 'failed' | 'challenge' | 'needs_login' | 'unavailable' | 'busy';
  summary: string;
  findings?: string;
  providerUrl?: string;
  posts: ObservedSitePost[];
  published: number;
};

async function modelFor(agentId: string) {
  const [[config], [credential]] = await Promise.all([
    db()
      .select({ config: configurations.config })
      .from(configurations)
      .where(activeConfiguration(agentId))
      .orderBy(desc(configurations.version))
      .limit(1),
    db()
      .select({ encryptedKey: credentials.encryptedKey })
      .from(credentials)
      .where(eq(credentials.agentId, agentId)),
  ]);
  if (!config) throw new BrowserSessionError('The agent has no saved configuration.');
  const profile = resolveModelProfile(configSchema.parse(config.config).models, 'browser');
  return { profile, apiKey: resolveOpenRouterApiKey(agentId, credential?.encryptedKey).apiKey };
}

/** Playwright's errors for a slow, failing or closed page: the site's problem, not Orbit's. */
function isPageError(error: unknown) {
  return (
    error instanceof Error &&
    (error.name === 'TimeoutError' ||
      /Target (?:page, context or browser )?(?:has been )?closed|net::ERR_|Navigation failed|frame was detached/i.test(
        error.message,
      ))
  );
}

/** Record posts the agent saw so they appear in Conversations and People like the API path's. */
async function recordSeenPosts(
  agentId: string,
  site: BrowserSiteKey,
  posts: readonly ObservedSitePost[],
) {
  if (!posts.length) return;
  await db()
    .insert(sourceEvents)
    .values(
      posts.slice(0, 50).map((post) => ({
        agentId,
        provider: BROWSER_PROVIDER,
        providerEventId: `${site}:${post.id}`,
        accountId: site,
        payload: { kind: 'browser-post', site, url: post.url },
        text: post.text,
        authorId: `${site}:${normalizeHandle(post.authorHandle)}`,
        authorUsername: post.authorHandle,
        authorName: post.authorName ?? null,
        providerCreatedAt: post.createdAt ? new Date(post.createdAt) : null,
      })),
    )
    .onConflictDoNothing();
}

/**
 * One piece of browser work for an agent: hold its session, log in on its own when needed, run
 * the browser model and save the profile. Model calls are reserved a few at a time (see budget.ts).
 */
export async function performBrowserWork(options: {
  agentId: string;
  /** x, reddit, one of the agent's added domains, or web for the open web. */
  site: BrowserSiteKey;
  mode: 'task' | 'submit';
  goal: string;
  approvedText?: string;
  /** Submit mode: the approved action; the session publishes only for its target. */
  submission?: BrowserSubmitPlan;
  /** The agent's session the work is for; the token when that session is waiting for it. */
  agentSession?: { id: string; token?: string };
  intentId?: string | null;
  holder: string;
  /**
   * Whether a full-control site may be changed: the work is real, not a test. The browser
   * session also checks the global outbound pause and the agent's lifecycle before each change.
   */
  mayWrite?: boolean;
  maxSteps: number;
  signal: AbortSignal;
  requiredTool: string;
  /**
   * Submit mode: called with the prepared session before it closes, outside any transaction.
   * The caller runs its final checks and clicks the prepared control through `publish`.
   */
  onReady?: (publish: () => ReturnType<BrowserSession['publish']>) => Promise<void>;
  fetchImpl?: typeof fetch;
}): Promise<BrowserWorkOutcome> {
  const { agentId, signal } = options;
  const empty = { posts: [], published: 0 };
  const site = await resolveBrowserSite(agentId, options.site);
  if (!site)
    return {
      ...empty,
      status: 'unavailable',
      summary:
        options.site === OPEN_WEB
          ? 'This agent may not read the open web. An administrator can allow it under Browser in Settings.'
          : `${options.site} is not one of this agent’s sites.`,
    };
  // Built-in sites need the agent's own account; added sites log in only when one is stored.
  let account = site.key === OPEN_WEB ? undefined : await loadBrowserAccount(agentId, site.key);
  if (!account && site.builtIn)
    return {
      ...empty,
      status: 'unavailable',
      summary: `This agent has no ${site.label} account in Orbit.`,
    };
  /** Why this account waits for an administrator, or undefined when the agent may log in. */
  const held = (status?: BrowserAccountStatus): BrowserWorkOutcome | undefined =>
    status === 'challenge'
      ? {
          ...empty,
          status: 'challenge',
          summary: `${site.label} asked for a check only an administrator can complete. They can take over in the agent’s Activity, under Browser.`,
        }
      : // Typing a password the site did not accept again on every run can lock the account.
        status === 'rejected'
        ? {
            ...empty,
            status: 'needs_login',
            summary: `Orbit stopped logging in to ${site.label}, because the last log-in failed after the password was entered. An administrator can check the log-in and save the password again under Abilities, or take over under Activity and sign in.`,
          }
        : undefined;
  const waiting = held(account?.status);
  if (waiting) return waiting;
  const { profile, apiKey } = await modelFor(agentId);
  const quote = await quoteOpenRouter(profile, signal, { requireTools: true }, options.fetchImpl);
  const budget = browserBudget({
    perCallMicros: quote?.upperBoundMicros,
    reserve: (upperBoundMicros, providerCalls) =>
      reserveRequestQuota(agentId, upperBoundMicros, {
        providerCalls,
        signal,
        requiredTool: options.requiredTool,
        ...(options.agentSession?.token && {
          sessionId: options.agentSession.id,
          token: options.agentSession.token,
        }),
      }),
  });
  // Reserve the first calls before opening the browser, so a spent budget fails fast.
  await budget.beforeCall();
  const calls = { beforeCall: budget.beforeCall, afterCall: budget.afterCall };
  let session: BrowserSession | undefined;
  let save = false;
  /** The password was typed and the site has not shown the account since. */
  const attempt = { unanswered: false };
  try {
    session = await BrowserSession.open({
      agentId,
      site,
      purpose: options.mode,
      holder: options.holder,
      signal,
      agentSessionId: options.agentSession?.id,
      intentId: options.intentId,
      submission: options.submission,
      mayWrite: options.mayWrite,
    });
    // The open web has no home: the agent opens the pages it needs.
    if (site.home) await session.goto(site.home);
    let page = await session.observe();
    await session.record(site.home ? 'open home' : 'start');
    save = true;
    if (account && !looksLoggedIn(site, page, account)) {
      // Another visit or an administrator may have changed the account during the wait.
      account = await loadBrowserAccount(agentId, site.key);
      if (!account)
        return {
          ...empty,
          status: 'unavailable',
          summary: `This agent’s ${site.label} account was removed.`,
        };
      const changed = held(account.status);
      if (changed) return changed;
      const opened = session;
      const current = account;
      const login = await opened.duringLogin(() =>
        runBrowserAgent({
          session: opened,
          mode: 'login',
          goal: `Log in to ${site.label} as ${current.username}. Start from ${site.login ?? site.home}.`,
          apiKey,
          profile,
          maxSteps: options.maxSteps,
          signal,
          account: current,
          onPassword: (typed) => {
            attempt.unanswered = typed;
          },
          ...calls,
          fetchImpl: options.fetchImpl,
        }),
      );
      if (site.home) await session.goto(site.home);
      page = await session.observe();
      if (!looksLoggedIn(site, page, account)) {
        const challenged = login.status === 'challenge' || page.challenge;
        // The log-in can look finished on one page while the site's home still asks for it.
        const reason =
          login.status === 'done'
            ? `${site.label} still shows its home page signed out.`
            : login.summary;
        await setBrowserAccountStatus(
          account,
          challenged ? 'challenge' : attempt.unanswered ? 'rejected' : 'needs_login',
          reason,
        );
        attempt.unanswered = false;
        return {
          ...empty,
          status: challenged ? 'challenge' : 'needs_login',
          summary: challenged
            ? `${site.label} asked for a human check. An administrator can take over in the agent’s Activity, under Browser.`
            : `Log-in did not complete: ${reason}`,
        };
      }
      attempt.unanswered = false;
      // Save right after a successful log-in so a later failure does not lose it.
      await session.saveProfile();
    }
    if (account) await setBrowserAccountStatus(account, 'active', null);
    const result = await runBrowserAgent({
      session,
      mode: options.mode,
      goal: options.goal,
      approvedText: options.approvedText,
      apiKey,
      profile,
      maxSteps: options.maxSteps,
      signal,
      account,
      ...calls,
      fetchImpl: options.fetchImpl,
    });
    if (result.status === 'challenge' && account)
      await setBrowserAccountStatus(account, 'challenge', result.summary);
    await recordSeenPosts(agentId, site.key, result.posts);
    const ready = result.readyRef;
    if (options.mode === 'submit' && ready === undefined && result.status === 'done')
      return { ...empty, status: 'failed', summary: 'The action was not prepared for publishing.' };
    // Only a handover that ended as done is published.
    if (options.mode === 'submit' && ready !== undefined && result.status === 'done') {
      const prepared = session;
      await options.onReady?.(() => prepared.publish(ready));
      await session.record('publish', { published: session.published }).catch(() => undefined);
    }
    return {
      status: result.status,
      summary: result.summary,
      findings: result.findings,
      providerUrl: result.providerUrl,
      posts: result.posts,
      published: session.published,
    };
  } catch (error) {
    if (error instanceof BrowserBusyError)
      return { ...empty, status: 'busy', summary: error.message };
    // A log-in cut off here may have sent a wrong password. One more try is safe; a second waits.
    if (account && attempt.unanswered)
      await setBrowserAccountStatus(
        account,
        account.status === 'needs_login' ? 'rejected' : 'needs_login',
        `The log-in was cut off before ${site.label} confirmed it.`,
      );
    // Settings then names the refusal; the next successful visit clears it.
    else if (account && error instanceof BrowserPageError && error.refused)
      await setBrowserAccountStatus(account, 'failed', error.message);
    if (error instanceof BrowserSessionError || error instanceof BudgetError)
      return { ...empty, status: 'failed', summary: error.message };
    if (!signal.aborted && isPageError(error))
      return {
        ...empty,
        status: 'failed',
        // Orbit closing the browser, for a takeover or a pause, also surfaces as a page error.
        summary: session?.isClosed
          ? session.closedReason
          : `${site.label} did not respond in time or the page closed. Try again later.`,
      };
    throw error;
  } finally {
    await session?.close(save).catch(() => undefined);
    await budget.settle();
  }
}
