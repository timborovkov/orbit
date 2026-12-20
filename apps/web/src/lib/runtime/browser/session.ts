import type { Browser, BrowserContext, Page, Route } from 'playwright-core';

import {
  type BrowserSiteId,
  browserSites,
  isPublishControl,
  isPublishRequest,
  onSiteDomain,
} from '@/lib/browser/sites';
import { browserViewport, type TakeoverInput } from '@/lib/browser/takeover';
import { db } from '@/lib/db';
import {
  acquireBrowserLease,
  loadBrowserProfile,
  pruneBrowserScreenshots,
  releaseBrowserLease,
  renewBrowserLease,
  saveBrowserProfile,
} from '@/lib/runtime/browser/store';
import { isPublicPage, publicPageUrl } from '@/lib/runtime/research/urls';
import { type BrowserPurpose, browserSteps } from '@/lib/schema';
import { putObject, storageConfigured } from '@/lib/storage/objects';

export class BrowserSessionError extends Error {}

export class BrowserBusyError extends BrowserSessionError {
  constructor() {
    super('The agent’s browser is busy with other work. Try later.');
  }
}

export type PageElement = { ref: number; role: string; label: string; testId?: string };
export type ObservedSitePost = {
  id: string;
  url: string;
  authorHandle: string;
  authorName?: string;
  text: string;
  createdAt?: string;
};
export type PageObservation = {
  url: string;
  title: string;
  elements: PageElement[];
  text: string;
  posts: ObservedSitePost[];
  challenge: boolean;
};

const viewport = browserViewport;
let shared: Promise<Browser> | undefined;
let active = 0;
const waiting: (() => void)[] = [];

function maxSessions() {
  const value = Number(process.env.BROWSER_MAX_SESSIONS ?? 2);
  return Number.isInteger(value) && value > 0 && value <= 16 ? value : 2;
}

async function browser() {
  shared ??= import('playwright-core').then(({ chromium }) =>
    chromium.launch({
      headless: true,
      executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined,
      args: ['--disable-dev-shm-usage', '--no-first-run', '--disable-background-networking'],
    }),
  );
  const instance = await shared.catch((error: unknown) => {
    shared = undefined;
    throw error;
  });
  if (!instance.isConnected()) {
    shared = undefined;
    return browser();
  }
  return instance;
}

async function slot(signal: AbortSignal) {
  while (active >= maxSessions()) {
    signal.throwIfAborted();
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
      setTimeout(resolve, 2000);
    });
  }
  active++;
}

/** Close the shared Chromium on worker shutdown. */
export async function closeBrowser() {
  const current = shared;
  shared = undefined;
  await (await current?.catch(() => undefined))?.close().catch(() => undefined);
}

function releaseSlot() {
  active = Math.max(0, active - 1);
  waiting.shift()?.();
}

/** Latest frame per agent, read by the worker's private live-view endpoint. */
const frames = new Map<
  string,
  { jpeg: Uint8Array; at: number; sessionId: string; purpose: BrowserPurpose }
>();
const open = new Map<string, BrowserSession>();

export function latestFrame(agentId: string) {
  return frames.get(agentId);
}

export function openSession(agentId: string) {
  return open.get(agentId);
}

const publicHosts = new Map<string, { ok: boolean; at: number }>();

/** Only the public internet: never PostgreSQL, RustFS, the web service or other private hosts. */
export async function browserRequestAllowed(value: string, signal: AbortSignal) {
  if (/^(?:data|blob|about):/i.test(value)) return true;
  const url = publicPageUrl(value);
  if (!url) return false;
  const cached = publicHosts.get(url.hostname);
  if (cached && Date.now() - cached.at < 300_000) return cached.ok;
  const ok = await isPublicPage(url, signal);
  publicHosts.set(url.hostname, { ok, at: Date.now() });
  return ok;
}

const observeScript = () => {
  const selector =
    'a[href],button,input:not([type=hidden]),textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=textbox],[role=searchbox],[contenteditable=true]';
  const elements: { ref: number; role: string; label: string; testId?: string }[] = [];
  let ref = 0;
  for (const node of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
    node.removeAttribute('data-orbit-ref');
    const rect = node.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2 || rect.bottom < 0 || rect.top > innerHeight * 1.5)
      continue;
    if (elements.length >= 90) continue;
    const input = node as HTMLInputElement;
    const label = (
      node.getAttribute('aria-label') ||
      node.innerText ||
      input.placeholder ||
      node.getAttribute('title') ||
      (input.type === 'submit' ? input.value : '') ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    const role =
      node.getAttribute('role') ||
      (node.tagName === 'A'
        ? 'link'
        : node.tagName === 'INPUT'
          ? `input:${input.type || 'text'}`
          : node.tagName.toLowerCase());
    ref++;
    node.setAttribute('data-orbit-ref', String(ref));
    const testId = node.getAttribute('data-testid') ?? undefined;
    elements.push({ ref, role, label, ...(testId ? { testId } : {}) });
  }
  const posts: {
    id: string;
    url: string;
    authorHandle: string;
    authorName?: string;
    text: string;
    createdAt?: string;
  }[] = [];
  for (const article of Array.from(
    document.querySelectorAll<HTMLElement>('article[data-testid="tweet"]'),
  ).slice(0, 20)) {
    const time = article.querySelector('time');
    const link = time?.closest('a')?.getAttribute('href') ?? '';
    const match = link.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/);
    if (!match) continue;
    const name = article.querySelector('[data-testid="User-Name"]')?.textContent ?? '';
    posts.push({
      id: match[2],
      url: 'https://x.com' + match[0],
      authorHandle: match[1],
      authorName: name.split('@')[0]?.trim() || undefined,
      text: (article.querySelector('[data-testid="tweetText"]')?.textContent ?? '').slice(0, 2000),
      createdAt: time?.getAttribute('datetime') ?? undefined,
    });
  }
  for (const post of Array.from(document.querySelectorAll<HTMLElement>('shreddit-post')).slice(
    0,
    20,
  )) {
    const permalink = post.getAttribute('permalink') ?? '';
    const author = post.getAttribute('author') ?? '';
    const id = post.getAttribute('id') ?? '';
    if (!permalink || !author || !id) continue;
    posts.push({
      id,
      url: 'https://www.reddit.com' + permalink,
      authorHandle: author,
      text: [post.getAttribute('post-title'), post.querySelector('[slot="text-body"]')?.textContent]
        .filter(Boolean)
        .join('\n')
        .slice(0, 2000),
      createdAt: post.getAttribute('created-timestamp') ?? undefined,
    });
  }
  const challenge = Boolean(
    document.querySelector(
      'iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="arkoselabs"],iframe[src*="funcaptcha"],iframe[src*="challenges.cloudflare"],#arkose_iframe',
    ),
  );
  return {
    url: location.href,
    title: document.title,
    elements,
    text: (document.body?.innerText ?? '').replace(/\n{3,}/g, '\n\n').slice(0, 6000),
    posts,
    challenge,
  };
};

const searchField = /search|query|\bq\b/i;

/**
 * One agent's browser session. It holds the agent's lease, loads and saves its profile, and
 * applies the guards for its purpose: browsing never publishes, a submission publishes once.
 */
export class BrowserSession {
  readonly page: Page;
  private step = 0;
  private renew: ReturnType<typeof setInterval>;
  private publishes = 0;
  /** A submission's single publishing request is allowed only while Orbit clicks it. */
  private armed = false;
  private closed = false;
  observed?: PageObservation;

  private constructor(
    readonly agentId: string,
    readonly site: BrowserSiteId,
    readonly purpose: BrowserPurpose,
    readonly sessionId: string,
    private readonly context: BrowserContext,
    page: Page,
    private readonly owner: { runId?: string | null; intentId?: string | null },
    private readonly signal: AbortSignal,
  ) {
    this.page = page;
    this.renew = setInterval(() => {
      void renewBrowserLease(agentId, sessionId).then((held) => {
        if (!held) void this.close(false);
      });
    }, 30_000);
  }

  static async open(options: {
    agentId: string;
    site: BrowserSiteId;
    purpose: BrowserPurpose;
    holder: string;
    signal: AbortSignal;
    runId?: string | null;
    intentId?: string | null;
    waitMs?: number;
  }) {
    const { agentId, site, purpose, holder, signal } = options;
    const sessionId = await acquireBrowserLease(agentId, purpose, holder, signal, options.waitMs);
    if (!sessionId) throw new BrowserBusyError();
    let context: BrowserContext | undefined;
    await slot(signal).catch(async (error: unknown) => {
      await releaseBrowserLease(agentId, sessionId);
      throw error;
    });
    try {
      const state = await loadBrowserProfile(agentId);
      context = await (
        await browser()
      ).newContext({
        viewport,
        locale: 'en-US',
        acceptDownloads: false,
        serviceWorkers: 'block',
        storageState: state,
      });
      const page = await context.newPage();
      const session = new BrowserSession(
        agentId,
        site,
        purpose,
        sessionId,
        context,
        page,
        { runId: options.runId, intentId: options.intentId },
        signal,
      );
      await context.route('**/*', (route) => session.guard(route));
      page.on('download', (download) => void download.cancel());
      open.set(agentId, session);
      return session;
    } catch (error) {
      await context?.close().catch(() => undefined);
      releaseSlot();
      await releaseBrowserLease(agentId, sessionId);
      throw error;
    }
  }

  private async guard(route: Route) {
    const request = route.request();
    const url = request.url();
    if (!(await browserRequestAllowed(url, this.signal).catch(() => false)))
      return route.abort('blockedbyclient');
    if (isPublishRequest(this.site, url, request.method()) && this.purpose !== 'takeover') {
      if (!this.armed || this.publishes >= 1) return route.abort('blockedbyclient');
      this.publishes++;
    }
    return route.continue();
  }

  get published() {
    return this.publishes;
  }

  async goto(value: string) {
    const url = URL.parse(value);
    if (!url || !onSiteDomain(this.site, url))
      throw new BrowserSessionError(`Only ${browserSites[this.site].label} pages can be opened.`);
    await this.page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await this.settle();
  }

  async settle() {
    await this.page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => undefined);
  }

  async observe() {
    this.observed = await this.page.evaluate(observeScript);
    return this.observed;
  }

  private element(ref: number) {
    const element = this.observed?.elements.find((entry) => entry.ref === ref);
    if (!element) throw new BrowserSessionError('Observe the page again; that element is gone.');
    return { element, locator: this.page.locator(`[data-orbit-ref="${ref}"]`).first() };
  }

  private publishesOnClick(element: PageElement) {
    // X labels the button that only opens the composer "Post".
    if (element.testId === 'SideNav_NewTweet_Button') return false;
    return (
      isPublishControl(this.site, element.label) ||
      /^(?:like|unlike|retweet|unretweet|tweetButton|tweetButtonInline|dmComposerSendButton|confirmationSheetConfirm|.*-follow|.*-unfollow)$/.test(
        element.testId ?? '',
      )
    );
  }

  async click(ref: number) {
    const { element, locator } = this.element(ref);
    if (this.purpose !== 'takeover' && this.publishesOnClick(element))
      throw new BrowserSessionError(
        this.purpose === 'submit'
          ? 'Do not click the publishing control. Call ready with its number instead.'
          : 'Browsing cannot publish. Use browser.submit for posts, replies, likes, follows and messages.',
      );
    await locator.click({ timeout: 10_000 });
    await this.settle();
  }

  /** Whether an observed element looks like the control that publishes. */
  isPublishControl(ref: number) {
    return this.publishesOnClick(this.element(ref).element);
  }

  /**
   * Click the prepared publishing control, allowing exactly one publishing request. Throws
   * only when the request may have reached the site; `sent: false` means nothing left.
   */
  async publish(
    ref: number,
  ): Promise<
    { sent: false; error: string } | { sent: true; ok: boolean; status: number; body: unknown }
  > {
    if (this.purpose !== 'submit' || this.publishes)
      return { sent: false, error: 'This session cannot publish.' };
    const { element, locator } = this.element(ref);
    if (!this.publishesOnClick(element))
      return { sent: false, error: 'The prepared control no longer publishes.' };
    this.armed = true;
    try {
      const response = this.page.waitForResponse(
        (candidate) =>
          isPublishRequest(this.site, candidate.url(), candidate.request().method()) &&
          this.publishes > 0,
        { timeout: 20_000 },
      );
      response.catch(() => undefined);
      try {
        await locator.click({ timeout: 10_000 });
      } catch {
        if (!this.publishes)
          return { sent: false, error: 'The publishing control was not clickable.' };
      }
      if (!this.publishes) {
        await this.page.waitForTimeout(3000);
        if (!this.publishes) return { sent: false, error: 'The site did not send the action.' };
      }
      const result = await response;
      const body: unknown = await result.json().catch(() => null);
      await this.settle();
      return { sent: true, ok: result.ok(), status: result.status(), body };
    } finally {
      this.armed = false;
    }
  }

  /** Free text only into search fields; anything else must be an approved submission. */
  async typeSearch(ref: number, text: string) {
    const { element, locator } = this.element(ref);
    if (
      !/searchbox|input:search|input:text|textbox/.test(element.role) ||
      !searchField.test(element.label + ' ' + (element.testId ?? ''))
    )
      throw new BrowserSessionError('Free text can only be typed into a search field.');
    await locator.fill(text.slice(0, 200), { timeout: 10_000 });
  }

  async typeApproved(ref: number, text: string) {
    if (this.purpose !== 'submit')
      throw new BrowserSessionError('Approved text is typed only when carrying out a submission.');
    const { locator } = this.element(ref);
    await locator.click({ timeout: 10_000 });
    await this.page.keyboard.insertText(text);
  }

  /** Types a stored secret, and only into a page on the site's registered domain. */
  async typeSecret(ref: number, value: string) {
    if (!onSiteDomain(this.site, this.page.url()))
      throw new BrowserSessionError(
        `Secrets are typed only on ${browserSites[this.site].domains.join(' or ')}.`,
      );
    const { element, locator } = this.element(ref);
    if (!/^input:|textbox/.test(element.role))
      throw new BrowserSessionError('Choose a text field for this secret.');
    await locator.fill(value, { timeout: 10_000 });
  }

  async press(key: 'Enter' | 'Escape' | 'Tab') {
    if (
      key === 'Enter' &&
      this.purpose !== 'submit' &&
      this.purpose !== 'login' &&
      this.purpose !== 'takeover'
    ) {
      const focused = await this.page.evaluate(() => {
        const node = document.activeElement as HTMLElement | null;
        return `${node?.getAttribute('aria-label') ?? ''} ${node?.getAttribute('placeholder') ?? ''} ${node?.getAttribute('data-testid') ?? ''} ${node?.getAttribute('name') ?? ''}`;
      });
      if (!searchField.test(focused))
        throw new BrowserSessionError('Enter can only submit a search while browsing.');
    }
    await this.page.keyboard.press(key);
    await this.settle();
  }

  async scroll(direction: 'down' | 'up') {
    await this.page.mouse.wheel(0, direction === 'down' ? 800 : -800);
    await this.page.waitForTimeout(800);
  }

  /** Refresh the live view without saving a step. */
  async refreshFrame() {
    if (this.closed) return;
    const jpeg = await this.page
      .screenshot({ type: 'jpeg', quality: 60, timeout: 10_000 })
      .catch(() => undefined);
    if (jpeg)
      frames.set(this.agentId, {
        jpeg,
        at: Date.now(),
        sessionId: this.sessionId,
        purpose: this.purpose,
      });
  }

  /** An administrator's input during takeover, in page coordinates. */
  async takeoverInput(input: TakeoverInput) {
    if (this.purpose !== 'takeover')
      throw new BrowserSessionError('Only an administrator takeover accepts direct input.');
    if (input.type === 'click') {
      const x = Math.min(Math.max(0, input.x), viewport.width);
      const y = Math.min(Math.max(0, input.y), viewport.height);
      await this.page.mouse.click(x, y);
    } else if (input.type === 'type') await this.page.keyboard.insertText(input.text);
    else if (input.type === 'key') await this.page.keyboard.press(input.key);
    else if (input.type === 'scroll') await this.page.mouse.wheel(0, input.dy);
    else await this.goto(input.url);
    await this.page.waitForTimeout(300);
    await this.refreshFrame();
  }

  get isClosed() {
    return this.closed;
  }

  /** Save a step and its screenshot for replay, and refresh the live view. */
  async record(action: string, detail: Record<string, unknown> = {}) {
    const step = ++this.step;
    const jpeg = await this.page
      .screenshot({ type: 'jpeg', quality: 60, timeout: 10_000 })
      .catch(() => undefined);
    let screenshotKey: string | null = null;
    if (jpeg) {
      frames.set(this.agentId, {
        jpeg,
        at: Date.now(),
        sessionId: this.sessionId,
        purpose: this.purpose,
      });
      if (storageConfigured()) {
        screenshotKey = `agents/${this.agentId}/browser/${this.sessionId}/${step}.jpg`;
        await putObject(screenshotKey, jpeg, 'image/jpeg').catch(() => {
          screenshotKey = null;
        });
      }
    }
    await db()
      .insert(browserSteps)
      .values({
        agentId: this.agentId,
        sessionId: this.sessionId,
        runId: this.owner.runId ?? null,
        intentId: this.owner.intentId ?? null,
        site: this.site,
        purpose: this.purpose,
        step,
        action,
        detail,
        url: this.page.url().slice(0, 2048),
        screenshotKey,
      });
  }

  /** Close the session; save the profile unless the session ended in an unknown state. */
  async close(save = true) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.renew);
    try {
      if (save) {
        const state = await this.context.storageState();
        await saveBrowserProfile(this.agentId, state);
      }
    } finally {
      await this.context.close().catch(() => undefined);
      releaseSlot();
      if (open.get(this.agentId) === this) open.delete(this.agentId);
      frames.delete(this.agentId);
      await releaseBrowserLease(this.agentId, this.sessionId);
      void pruneBrowserScreenshots().catch(() => undefined);
    }
  }

  async saveProfile() {
    await saveBrowserProfile(this.agentId, await this.context.storageState());
  }
}
