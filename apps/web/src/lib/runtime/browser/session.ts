import { and, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import type {
  Browser,
  BrowserContext,
  Frame,
  Locator,
  Page,
  Request,
  Response,
  Route,
} from 'playwright-core';

import {
  type BrowserSiteId,
  browserSiteIds,
  type BrowserSiteRules,
  browserSites,
  isAccountWrite,
  isPublishControl,
  isPublishRequest,
  isReadRequest,
  isWriteMethod,
  normalizeHandle,
  onRulesDomain,
  onSiteDomain,
  OPEN_WEB,
} from '@/lib/browser/sites';
import type { BrowserSubmitPlan } from '@/lib/browser/submit';
import { browserViewport, type TakeoverEvent, type TakeoverReply } from '@/lib/browser/takeover';
import { parseBudgets } from '@/lib/budgets';
import { db } from '@/lib/db';
import { browserDisplay, closeBrowserDisplay } from '@/lib/runtime/browser/display';
import { egressProxy } from '@/lib/runtime/browser/egress';
import { pageLoadFailure } from '@/lib/runtime/browser/page-error';
import { guardSockets, isWorkerScript, loadWorkerScript } from '@/lib/runtime/browser/sockets';
import {
  acquireBrowserLease,
  loadAgentBrowserSites,
  openBrowserProfile,
  releaseBrowserLease,
  renewBrowserLease,
  saveBrowserProfile,
} from '@/lib/runtime/browser/store';
import { BrowserView } from '@/lib/runtime/browser/view';
import { recordOutboundUsage } from '@/lib/runtime/outbound/usage';
import { isPublicPage, publicPageUrl } from '@/lib/runtime/research/urls';
import {
  agentBrowserSites,
  agents,
  browserAccounts,
  type BrowserPurpose,
  browserSteps,
  controls,
  policyDecisions,
  usageCounters,
} from '@/lib/schema';
import { putObject, storageConfigured } from '@/lib/storage/objects';

/** A change a full-control session made, as the policy log records it. */
const BROWSER_WRITE = 'browser.write';

export class BrowserSessionError extends Error {}

export class BrowserBusyError extends BrowserSessionError {
  constructor() {
    super('The browser is busy with other work. Try later.');
  }
}

/** A page that did not load, with the reason in the message. */
export class BrowserPageError extends BrowserSessionError {
  constructor(
    message: string,
    readonly refused: boolean,
  ) {
    super(message);
  }
}

export type PageElement = {
  ref: number;
  role: string;
  label: string;
  testId?: string;
  /** Where a link leads, unless its address is too long to be of use. */
  href?: string;
  disabled?: true;
  /** Whether a tick box, option or switch is on. */
  checked?: boolean;
  /** Something is typed in the field. What it is stays out: it can be a log-in value. */
  filled?: true;
  /** The control belongs to a popup over the page. */
  popup?: true;
  /** The control is in an embedded frame, which can show another account than the page does. */
  embedded?: true;
};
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
  /** The beginning of the page's text; `readText` gives the rest. */
  text: string;
  textLength?: number;
  /** The beginning of the text in the page's embedded frames. */
  embeddedText?: string;
  /** Visible controls left out because the page has too many. */
  omitted?: number;
  posts: ObservedSitePost[];
  challenge: boolean;
  /** The site's signed-in cookie is present, for sites that have a known one. */
  hasSession?: boolean;
};

const viewport = browserViewport;
let shared: Promise<Browser> | undefined;
let active = 0;
let browsing = 0;
const waiting: (() => void)[] = [];

/** One for each agent session the worker runs at once, and one for approved actions. */
const DEFAULT_MAX_SESSIONS = 4;

function maxSessions() {
  const value = Number(process.env.BROWSER_MAX_SESSIONS || DEFAULT_MAX_SESSIONS);
  return Number.isInteger(value) && value > 0 && value <= 16 ? value : DEFAULT_MAX_SESSIONS;
}

/**
 * Tests run the real browser against local fixture sites: their own egress proxy, and trust in
 * the fixtures' self-signed certificate. Production never sets this.
 */
let testNetwork: { proxy: string } | undefined;

export async function useTestBrowserNetwork(network: { proxy: string } | undefined) {
  await closeBrowser();
  testNetwork = network;
}

async function browser() {
  shared ??= Promise.all([
    import('playwright-core'),
    testNetwork?.proxy ?? egressProxy(),
    browserDisplay(),
  ]).then(([{ chromium }, proxy, display]) =>
    chromium.launch({
      headless: false,
      env: { ...process.env, ...(display && { DISPLAY: display }) },
      // The worker owns shutdown: it saves open sessions, then calls closeBrowser. Playwright's
      // own handlers would close Chromium on the signal, before the profiles are saved.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      executablePath: process.env.BROWSER_EXECUTABLE_PATH || undefined,
      // Every connection, WebSockets included, leaves through Orbit's egress proxy, which
      // resolves the host itself and connects only to public addresses.
      proxy: { server: proxy, bypass: '<-loopback>' },
      args: [
        '--disable-dev-shm-usage',
        '--no-first-run',
        '--disable-background-networking',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--webrtc-ip-handling-policy=disable_non_proxied_udp',
        ...(testNetwork ? ['--ignore-certificate-errors'] : []),
      ],
    }),
  );
  // Several sessions may find the same browser gone. Only the first replaces it.
  const launched = shared;
  const instance = await launched.catch((error: unknown) => {
    if (shared === launched) shared = undefined;
    throw error;
  });
  if (!instance.isConnected()) {
    if (shared === launched) shared = undefined;
    return browser();
  }
  return instance;
}

/** How long a new tab may take to show its page. */
const NEW_TAB_MS = 15_000;

/** How long browsing waits for a slot before the agent goes on with something else. */
const SLOT_WAIT_MS = 60_000;

/** Browsing never takes the last slot of several, so that an approved action need not wait for it. */
async function slot(signal: AbortSignal, purpose: BrowserPurpose) {
  const task = purpose === 'task';
  const deadline = Date.now() + SLOT_WAIT_MS;
  while (active >= maxSessions() || (task && browsing >= Math.max(1, maxSessions() - 1))) {
    signal.throwIfAborted();
    if (task && Date.now() > deadline) throw new BrowserBusyError();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        // Poll again without leaving a stale waiter for releaseSlot to wake.
        const index = waiting.indexOf(wake);
        if (index >= 0) waiting.splice(index, 1);
        resolve();
      }, 2000);
      const wake = () => {
        clearTimeout(timer);
        resolve();
      };
      waiting.push(wake);
    });
  }
  active++;
  if (task) browsing++;
}

/** A hung page can keep Chromium from answering, so shutdown waits for sessions only this long. */
const shutdownSaveMs = 5_000;

async function forOpenSessions(run: (session: BrowserSession) => Promise<void>) {
  await Promise.race([
    Promise.allSettled([...open.values()].map(run)),
    new Promise((resolve) => setTimeout(resolve, shutdownSaveMs).unref()),
  ]);
}

/** Save the log-ins of every open session, which stays open. */
export async function saveOpenSessions() {
  await forOpenSessions((session) => session.saveProfile());
}

/** Close the shared Chromium on worker shutdown, saving any session still open. */
export async function closeBrowser() {
  await forOpenSessions((session) => session.close());
  const current = shared;
  shared = undefined;
  await (await current?.catch(() => undefined))?.close().catch(() => undefined);
  closeBrowserDisplay();
}

function releaseSlot(purpose: BrowserPurpose) {
  active = Math.max(0, active - 1);
  if (purpose === 'task') browsing = Math.max(0, browsing - 1);
  waiting.shift()?.();
}

const open = new Map<string, BrowserSession>();
/** Live views per agent, told when its session opens, paints or closes. */
const watchers = new Map<string, Set<() => void>>();

function notifyWatchers(agentId: string) {
  for (const watcher of watchers.get(agentId) ?? []) watcher();
}

/** Follow an agent's browser across sessions. Chromium sends frames only while someone watches. */
export function watchBrowser(agentId: string, onChange: () => void) {
  const current = watchers.get(agentId) ?? new Set();
  watchers.set(agentId, current.add(onChange));
  open.get(agentId)?.view.watch(true);
  return () => {
    current.delete(onChange);
    if (current.size || watchers.get(agentId) !== current) return;
    watchers.delete(agentId);
    open.get(agentId)?.view.watch(false);
  };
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

/** Frames of services that check for people. Orbit never works inside them. */
const captchaFrames =
  'iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="arkoselabs"],iframe[src*="funcaptcha"],iframe[src*="challenges.cloudflare"],#arkose_iframe';

const captchaUrl = /recaptcha|hcaptcha|arkoselabs|funcaptcha|challenges\.cloudflare/i;

/** The most controls listed from the page, and from each of a few embedded frames. */
const PAGE_CONTROLS = 120;
const FRAME_CONTROLS = 40;
const MAX_FRAMES = 5;
const FRAME_TEXT = 1500;
/** How long an observation waits for all frames together, and for finding the visible ones. */
const FRAMES_MS = 1500;
const FRAMES_SHOWN_MS = 500;

const observeScript = ({
  after,
  limit,
  captchaFrames,
}: {
  /** New numbers start after this one. */
  after: number;
  limit: number;
  captchaFrames: string;
}) => {
  const selector =
    'a[href],button,summary,input:not([type=hidden]),textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=checkbox],[role=radio],[role=switch],[role=textbox],[role=searchbox],[contenteditable=true]';
  const elements: {
    ref: number;
    role: string;
    label: string;
    testId?: string;
    href?: string;
    disabled?: true;
    checked?: boolean;
    filled?: true;
    popup?: true;
  }[] = [];
  let last = after;
  // A control keeps its number while it stays the same control, and no number is used twice: a
  // model can send several actions at once, the later ones chosen before the page changed.
  const scope = window as Window & {
    __orbitRefs?: WeakMap<Element, { ref: number; name: string }>;
  };
  const known = (scope.__orbitRefs ??= new WeakMap());
  /** Like `closest`, but on through the hosts of shadow roots. */
  const within = (node: Element, ancestors: string): boolean => {
    if (node.closest(ancestors)) return true;
    const root = node.getRootNode();
    return root instanceof ShadowRoot && within(root.host, ancestors);
  };
  /** The text a person sees in a label. Forms keep errors hidden there until they apply. */
  const shownText = (node: Element): string => {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.opacity === '0') return '';
    // A label around a list or a text box also holds its content, which is no part of the name.
    if (node.matches('select,textarea,script,style,[contenteditable]')) return '';
    const text = Array.from(node.childNodes, (child) =>
      child instanceof Element
        ? shownText(child)
        : child.nodeType === Node.TEXT_NODE && style.visibility === 'visible'
          ? (child.textContent ?? '')
          : '',
    ).join('');
    return /^(?:inline|contents)$/.test(style.display) ? text : ` ${text} `;
  };
  /** The text that labels a field, or names a control that shows only an icon. */
  const labelled = (node: HTMLElement) => {
    const root = node.getRootNode() as Document | ShadowRoot;
    const by = (node.getAttribute('aria-labelledby') ?? '')
      .split(/\s+/)
      .map((id) => (id ? root.getElementById(id) : null))
      .filter((label) => label !== null && label !== node);
    const labels = by.length ? by : Array.from((node as HTMLInputElement).labels ?? []);
    return labels
      .map((label) => shownText(label!))
      .join(' ')
      .trim();
  };
  const icon = (node: HTMLElement) =>
    node.querySelector('svg title')?.textContent ||
    node.querySelector('img[alt]:not([alt=""])')?.getAttribute('alt') ||
    node.querySelector('[aria-label]')?.getAttribute('aria-label') ||
    '';
  // Reddit renders its controls inside open shadow roots, which querySelectorAll does not enter.
  const nodes: HTMLElement[] = [];
  const collect = (root: Document | ShadowRoot) => {
    for (const node of Array.from(root.querySelectorAll<HTMLElement>('*'))) {
      if (node.matches(selector)) nodes.push(node);
      if (node.shadowRoot) collect(node.shadowRoot);
    }
  };
  collect(document);
  const visible: { node: HTMLElement; popup: boolean }[] = [];
  for (const node of nodes) {
    node.removeAttribute('data-orbit-ref');
    const rect = node.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2 || rect.bottom < 0 || rect.top > innerHeight * 1.5)
      continue;
    // Opacity does not count: styled tick boxes put a transparent input over the drawing.
    if (!node.checkVisibility({ visibilityProperty: true })) continue;
    visible.push({
      node,
      popup: within(node, 'dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]'),
    });
  }
  // A popup usually comes last in the page, and has to be dealt with first.
  const listed = [
    ...visible.filter(({ popup }) => popup),
    ...visible.filter(({ popup }) => !popup),
  ].slice(0, limit);
  for (const { node, popup } of listed) {
    const input = node as HTMLInputElement;
    const list = node instanceof HTMLSelectElement ? node : undefined;
    const field = node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement;
    const button = field && /^(?:submit|button|reset|image)$/.test(node.type);
    const toggle = field && /^(?:checkbox|radio)$/.test(node.type);
    // A rich text box holds its content as page text, which is not its name.
    const editor = !field && node.matches('[contenteditable=true],[role=textbox],[role=searchbox]');
    const labelText = labelled(node);
    // Both names of a field count: either can tell that it is a search field.
    const both =
      field && labelText && input.placeholder && labelText !== input.placeholder
        ? `${labelText} (${input.placeholder})`
        : '';
    const named = (
      node.getAttribute('aria-label') ||
      both ||
      (list || field || editor ? labelText : node.innerText || labelText) ||
      list?.name ||
      input.placeholder ||
      node.getAttribute('aria-placeholder') ||
      node.getAttribute('title') ||
      (button ? input.value || input.alt : '') ||
      (field || editor ? '' : icon(node)) ||
      ''
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    const options = Array.from(list?.options ?? [], (option) => option.label.trim());
    const label = list
      ? `${named}, set to "${list.selectedOptions[0]?.label.trim() ?? ''}", options: ${options.join(' | ')}`.slice(
          0,
          600,
        )
      : named;
    const link = node instanceof HTMLAnchorElement ? URL.parse(node.href) : null;
    const href =
      link && /^https?:$/.test(link.protocol)
        ? link.origin === location.origin
          ? link.pathname + link.search
          : link.href
        : '';
    const role =
      node.getAttribute('role') ||
      (node.tagName === 'A'
        ? 'link'
        : node.tagName === 'INPUT'
          ? `input:${input.type || 'text'}`
          : node.tagName.toLowerCase());
    const name = `${role} ${named} ${href}`;
    const before = known.get(node);
    const ref = before?.name === name ? before.ref : ++last;
    known.set(node, { ref, name });
    node.setAttribute('data-orbit-ref', String(ref));
    const testId = node.getAttribute('data-testid') ?? undefined;
    const ariaChecked = node.getAttribute('aria-checked');
    const checked = toggle
      ? (node as HTMLInputElement).checked
      : ariaChecked
        ? ariaChecked === 'true'
        : undefined;
    elements.push({
      ref,
      role,
      label,
      ...(testId ? { testId } : {}),
      ...(href && href.length <= 200 ? { href } : {}),
      ...(node.matches(':disabled') || within(node, '[aria-disabled=true]')
        ? { disabled: true }
        : {}),
      ...(checked === undefined ? {} : { checked }),
      ...((field && !button && !toggle && node.value) || (editor && node.innerText.trim())
        ? { filled: true }
        : {}),
      ...(popup ? { popup: true } : {}),
    });
  }
  const posts: {
    id: string;
    url: string;
    authorHandle: string;
    authorName?: string;
    text: string;
    createdAt?: string;
  }[] = [];
  // X serves two page versions. One names a post's parts by test id. The other uses element ids
  // that share a prefix, as in "r1-time" and "r1-text", and none for the post the page is about,
  // which is found by the page's own address.
  const onX = /(?:^|\.)(?:x|twitter)\.com$/.test(location.hostname);
  const statusPath = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/;
  const opened = location.pathname.match(statusPath)?.[2];
  for (const article of onX
    ? Array.from(document.querySelectorAll<HTMLElement>('article')).slice(0, 20)
    : []) {
    const time = article.querySelector('time');
    // The article's own link comes first: a reply can quote, and so link, the opened post.
    const own = Array.from(article.querySelectorAll('a[id$="-time"]')).find(
      (link) => link.closest('article') === article,
    );
    // By id alone: the address may spell the handle differently from the page's links.
    const main =
      opened && !own
        ? Array.from(article.querySelectorAll('a')).find(
            (link) => link.getAttribute('href')?.match(statusPath)?.[2] === opened,
          )
        : undefined;
    const stamp = time?.closest('a') ?? own ?? main ?? null;
    const match = (stamp?.getAttribute('href') ?? '').match(statusPath);
    if (!match) continue;
    let name: Element | null | undefined;
    let text: Element | null | undefined;
    if (time) {
      name = article.querySelector('[data-testid="User-Name"]');
      text = article.querySelector('[data-testid="tweetText"]');
    } else if (stamp === main) {
      name = Array.from(article.querySelectorAll(`a[href="/${match[1]}"]`)).find((link) =>
        link.textContent?.trim(),
      );
      // A quoted post sits in its own block with a link to itself; its text is not this post's.
      text = Array.from(article.querySelectorAll('[lang][dir]')).find((block) => {
        for (let node = block; node !== article; node = node.parentElement!) {
          const link = node.querySelector('a[href*="/status/"]');
          if (node.tagName === 'ARTICLE' || (link && !node.contains(stamp))) return false;
        }
        return true;
      });
    } else {
      const prefix = stamp!.id.slice(0, -'time'.length);
      name = document.getElementById(`${prefix}author`);
      text = document.getElementById(`${prefix}text`);
    }
    posts.push({
      id: match[2],
      url: 'https://x.com' + match[0],
      authorHandle: match[1],
      authorName: name?.textContent?.split('@')[0]?.trim() || undefined,
      text: (text?.textContent ?? '').slice(0, 2000),
      // The newer version shows only "21h"; an X post id holds its time in milliseconds.
      createdAt:
        time?.getAttribute('datetime') ??
        new Date(Number(BigInt(match[2]) >> BigInt(22)) + 1288834974657).toISOString(),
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
  for (const comment of Array.from(
    document.querySelectorAll<HTMLElement>('shreddit-comment'),
  ).slice(0, 40)) {
    const permalink = comment.getAttribute('permalink') ?? '';
    const author = comment.getAttribute('author') ?? '';
    const id = comment.getAttribute('thingid') ?? '';
    if (!permalink || !author || !id) continue;
    posts.push({
      id,
      url: 'https://www.reddit.com' + permalink,
      authorHandle: author,
      text: (comment.querySelector('[slot="comment"]')?.textContent ?? '').trim().slice(0, 2000),
      createdAt: comment.getAttribute('created') ?? undefined,
    });
  }
  // Pages load these frames hidden to watch for bots. Only one that shows asks a person anything.
  const challenge = Array.from(document.querySelectorAll<HTMLIFrameElement>(captchaFrames)).some(
    (frame) => {
      const rect = frame.getBoundingClientRect();
      return (
        rect.width >= 30 &&
        rect.height >= 30 &&
        rect.right > 0 &&
        rect.bottom + scrollY > 0 &&
        !/[?&]size=invisible\b/.test(frame.src) &&
        frame.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      );
    },
  );
  const text = (document.body?.innerText ?? '').replace(/\n{3,}/g, '\n\n');
  return {
    url: location.href,
    title: document.title,
    elements,
    omitted: visible.length - listed.length,
    text: text.slice(0, 6000),
    textLength: text.length,
    posts,
    challenge,
  };
};

const searchField = /search|query|\bq\b/i;

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const bounded = (value: string, flags = '') =>
  new RegExp(`(?:^|[^A-Za-z0-9_])${escapeRegExp(value)}(?![A-Za-z0-9_])`, flags);

/**
 * Whether a publishing request is the approved action: the kind of request the action sends,
 * for the approved target. `recipientId` is X's numeric id for the approved account, read from
 * the profile lookup the site makes; follows and messages on X are refused without it.
 */
function requestMatchesPlan(
  plan: BrowserSubmitPlan,
  url: string,
  body: string,
  recipientId: string | undefined,
) {
  if (plan.kind === 'action') return false;
  if (
    !browserSites[plan.site as BrowserSiteId].submitRequests[plan.kind].some((pattern) =>
      pattern.test(url),
    )
  )
    return false;
  const sent = `${url}\n${body}`;
  if (plan.kind === 'reply' || plan.kind === 'like') {
    if (!plan.targetId) return false;
    const id = escapeRegExp(plan.targetId.replace(/^t[13]_/, ''));
    if (plan.site === 'x') {
      const field = plan.kind === 'reply' ? 'in_reply_to_tweet_id' : 'tweet_id';
      return new RegExp(`"${field}"\\s*:\\s*"${id}"`).test(sent);
    }
    if (!new RegExp(`(?:^|[^A-Za-z0-9])(?:t[13]_)?${id}(?![A-Za-z0-9])`).test(sent)) return false;
    // A Reddit like is an upvote, never a downvote or a vote taken back.
    return (
      plan.kind === 'reply' ||
      /(?:^|[&?\s])dir=1(?![0-9])|"(?:dir|direction|vote_?state)"\s*:\s*(?:1|"up")/i.test(sent)
    );
  }
  if (plan.kind === 'post')
    return plan.site === 'x'
      ? !/"in_reply_to_tweet_id"\s*:\s*"\d/.test(sent)
      : Boolean(plan.handle) && bounded(plan.handle!.replace(/^r\//, ''), 'i').test(sent);
  // Follows and messages.
  if (plan.site === 'x') {
    if (!recipientId) return false;
    const id = escapeRegExp(recipientId);
    return plan.kind === 'follow'
      ? new RegExp(`(?:^|[&?\\s"])user_id"?\\s*[=:]\\s*"?${id}(?![0-9])`).test(sent)
      : new RegExp(
          `"(?:conversation_id|recipient_ids)"\\s*:\\s*\\[?"?[0-9,-]*(?<![0-9])${id}(?![0-9])`,
        ).test(sent);
  }
  if (!plan.handle || /(?:^|[&?\s])action=unsub\b/.test(sent)) return false;
  return bounded(plan.handle.replace(/^(?:r|u)\//, ''), 'i').test(sent);
}

/**
 * Same page: origin and path. With `query`, every query parameter of `b` must be on `a` with
 * the same value; `a` may carry more, such as one a site adds when a reply box opens. The
 * fragment never counts.
 */
function samePage(a: string, b: string, query = false) {
  const left = URL.parse(a);
  const right = URL.parse(b);
  if (!left || !right) return false;
  const path = (url: URL) => url.pathname.replace(/\/$/, '') || '/';
  return (
    left.origin === right.origin &&
    path(left) === path(right) &&
    (!query ||
      [...right.searchParams.keys()].every(
        (key) =>
          left.searchParams.getAll(key).join('\n') === right.searchParams.getAll(key).join('\n'),
      ))
  );
}

/**
 * Where a control's form sends, only when the control submits it natively to a target the page
 * names. A form without one, or a script on the control, may send anywhere on the site.
 */
function formTarget(locator: ReturnType<Page['locator']>) {
  return locator
    .evaluate((node) => {
      const submits =
        (node instanceof HTMLButtonElement && node.type === 'submit') ||
        (node instanceof HTMLInputElement && (node.type === 'submit' || node.type === 'image'));
      if (!submits || !node.form) return null;
      // `formAction` falls back to the page's own URL when the control sets none.
      const target = node.hasAttribute('formaction')
        ? node.formAction
        : node.form.getAttribute('action')?.trim()
          ? node.form.action
          : null;
      // A `javascript:` action, as server-action forms render, names no request.
      return target && /^https?:/i.test(target) ? target : null;
    })
    .catch(() => null);
}

/** Mark how the next form submission goes: natively, or stopped by a script that sends it. */
function watchSubmit(page: Page) {
  return page
    .evaluate(() => {
      const scope = window as Window & { __orbitSubmit?: Event; __orbitSubmitWatch?: boolean };
      scope.__orbitSubmit = undefined;
      if (scope.__orbitSubmitWatch) return;
      scope.__orbitSubmitWatch = true;
      // Captured first, so a handler that stops propagation cannot hide it. Whether a script
      // stopped the native submission is read from the event once the request arrives.
      window.addEventListener(
        'submit',
        (event) => {
          scope.__orbitSubmit = event;
        },
        true,
      );
    })
    .catch(() => undefined);
}

/**
 * A request to a GraphQL endpoint whose every operation is a query: a read the site sends as a
 * POST. Only an endpoint that says it is GraphQL counts, so a form field named `query` is not.
 */
function graphQLRead(request: Request) {
  const path = URL.parse(request.url())?.pathname ?? '';
  const type = request.headers()['content-type'] ?? '';
  if (!/(?:^|\/)graphql(?:\/|$)/i.test(path) && !/^application\/graphql/i.test(type)) return false;
  const body = request.postData();
  if (!body) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return false;
  }
  const operations = Array.isArray(parsed) ? parsed : [parsed];
  return (
    operations.length > 0 &&
    operations.every((operation) => {
      const query = (operation as { query?: unknown } | null)?.query;
      if (typeof query !== 'string') return false;
      const text = query.replace(/#[^\n]*/g, ' ').trim();
      return (
        /^(?:query(?:\s+\w+)?\s*[({@]|fragment\s+\w+\s+on\b|\{)/.test(text) &&
        !/\b(?:mutation|subscription)\b/.test(text)
      );
    })
  );
}

/** A frame can hang while it loads. It must not hold up the page around it. */
function inTime<T>(work: Promise<T>, ms: number) {
  return Promise.race([
    work.catch(() => undefined),
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms)),
  ]);
}

/**
 * What a frame shows on the part of the page that is observed: content, a check for people, or
 * nothing. A script can point a frame at a check without naming it in the page.
 */
async function frameShows(frame: Frame): Promise<'content' | 'captcha' | null> {
  const parent = frame.parentFrame();
  if (!parent) return 'content';
  const holder = await frame.frameElement();
  try {
    const { shown, captcha } = await holder.evaluate((node, captchas) => {
      const element = node as Element;
      const rect = element.getBoundingClientRect();
      return {
        captcha: element.matches(captchas),
        shown:
          rect.width >= 30 &&
          rect.height >= 30 &&
          rect.right > 0 &&
          rect.bottom > 0 &&
          rect.top <= innerHeight * 1.5 &&
          element.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
      };
    }, captchaFrames);
    const around = shown ? await frameShows(parent) : null;
    if (around !== 'content' || !(captcha || captchaUrl.test(frame.url()))) return around;
    // The badge of a check that runs in the background asks nothing.
    return /[?&]size=invisible\b/.test(frame.url()) ? null : 'captcha';
  } finally {
    await holder.dispose();
  }
}

/** Why a control did not take the input, as the agent can act on it, or null when unclear. */
function inputObstacle(locator: Locator) {
  return locator
    .evaluate(
      (node) => {
        const up = (from: Node) =>
          from.parentNode ?? (from instanceof ShadowRoot ? from.host : null);
        const holds = (outer: Node, inner: Node) => {
          for (let at: Node | null = inner; at; at = up(at)) if (at === outer) return true;
          return false;
        };
        if (node.matches(':disabled') || node.closest('[aria-disabled=true]'))
          return 'That control is disabled. Do what the page still needs first, such as filling in a field.';
        if ((node as HTMLInputElement).readOnly) return 'That field is read-only.';
        const rect = node.getBoundingClientRect();
        if (!node.checkVisibility({ visibilityProperty: true }) || !rect.width || !rect.height)
          return 'That control is no longer visible. Observe the page again.';
        const root = node.getRootNode() as Document | ShadowRoot;
        const top = root.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        if (top && !holds(node, top) && !holds(top, node))
          return 'Something on the page covers that control, such as a popup or a banner. Close it first, or scroll.';
        return null;
      },
      undefined,
      { timeout: 1000 },
    )
    .catch(() => 'That control is gone. Observe the page again.');
}

/** Use a control. When it does not take the input in time, the error says why. */
async function using(locator: Locator, run: (locator: Locator) => Promise<unknown>) {
  try {
    await run(locator);
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
    const obstacle = await inputObstacle(locator);
    throw obstacle ? new BrowserSessionError(obstacle) : error;
  }
}

/** Keys the agent may press; arrows move through suggestions. */
export const browserKeys = ['Enter', 'Escape', 'Tab', 'ArrowDown', 'ArrowUp'] as const;
type BrowserKey = (typeof browserKeys)[number];

/** The frame a request comes from, or undefined while its tab is still opening. */
function frameOf(request: Request) {
  try {
    return request.frame();
  } catch {
    return undefined;
  }
}

async function stopSignals(agentId: string) {
  const [[control], [agent]] = await Promise.all([
    db().select({ paused: controls.paused }).from(controls).where(eq(controls.id, 1)),
    db().select({ lifecycle: agents.lifecycle }).from(agents).where(eq(agents.id, agentId)),
  ]);
  return {
    paused: control?.paused ?? true,
    halted: agent?.lifecycle === 'paused' || agent?.lifecycle === 'stopped',
  };
}

const logInPath = /\/(?:log-?in|sign-?in|signin|auth|session\/new)(?:[/?#.]|$)/i;

async function sessionScope(agentId: string, site: BrowserSiteRules) {
  const sites = await loadAgentBrowserSites(agentId);
  const others = [...sites.builtIn, ...sites.added].filter((other) => other.key !== site.key);
  const otherHandles =
    site.builtIn || site.key === OPEN_WEB
      ? []
      : (
          await db()
            .select({ handle: browserAccounts.handle })
            .from(browserAccounts)
            .where(and(eq(browserAccounts.site, site.key), ne(browserAccounts.agentId, agentId)))
        ).map(({ handle }) => handle);
  return { others, openWeb: sites.openWeb, otherHandles };
}

/**
 * One agent's browser session. It holds the agent's lease, loads and saves its profile, and
 * applies the guards for its purpose: browsing never publishes, a submission publishes once.
 */
export class BrowserSession {
  private step = 0;
  /** A tab the page is opening, which the session goes on in. */
  private openingTab?: Promise<unknown>;
  /** The check of the page load a click started, which can outlast the click. */
  private navigating?: Promise<unknown>;
  private readonly firstTab: Page;
  private publishes = 0;
  /** While the agent logs in, control guards follow log-in rules; network guards do not change. */
  private loggingIn = false;
  /** A submission's single publishing request is allowed only while Orbit clicks it. */
  private armed = false;
  /** X's id for the approved account of a follow or message, from the site's own lookup. */
  private recipientId?: string;
  /** Changes a full-control session sent to its own site since the agent last counted them. */
  private writes = 0;
  /** When each of this session's changes was sent; recorded steps can lag behind them. */
  private writeTimes: number[] = [];
  /** Changes refused during the current input, and why. */
  private blockedWrites = 0;
  private budgetReason = '';
  /** Why the last input could not open the page it leads to. */
  private refusedLoad?: string;
  /** Closes the session when outbound actions are paused or the agent is paused or stopped. */
  private stopWatch?: ReturnType<typeof setInterval>;
  /** Ask first: the form the approved control submits, when it has one. */
  private armedTarget: string | null = null;
  /** Ask first: writes to the published request's endpoint refused after it, in the same click. */
  private refusedAfterPublish = 0;
  /** The one request a submission let through; its response is the action's result. */
  private publishedRequest?: Request;
  private closed = false;
  /** The session was closed by a pause or stop. */
  private stopped = false;
  /** An administrator took the browser over from this session. */
  private interrupted = false;
  readonly view: BrowserView;
  observed?: PageObservation;
  /** The embedded frames of the observed controls that are not on the page itself. */
  private readonly frames = new Map<number, Frame>();
  /** The highest number an observed control may have had in this session. */
  private lastRef = 0;

  private constructor(
    readonly agentId: string,
    readonly site: BrowserSiteRules,
    readonly purpose: BrowserPurpose,
    readonly sessionId: string,
    private readonly context: BrowserContext,
    page: Page,
    private readonly owner: {
      agentSessionId?: string;
      intentId?: string | null;
    },
    private readonly signal: AbortSignal,
    private readonly lease: { renew: ReturnType<typeof setInterval> },
    /** The profile generation this session loaded; saving drops sites reset since. */
    private readonly generation: number,
    /**
     * The agent's other sites, whose cookies the profile also holds; whether it may read any
     * public page; and handles other Orbit agents use on this site.
     */
    private readonly scope: {
      others: BrowserSiteRules[];
      openWeb: boolean;
      otherHandles: string[];
    },
    private readonly submission?: BrowserSubmitPlan,
    private readonly mayWrite = false,
  ) {
    this.firstTab = page;
    this.view = new BrowserView(
      context,
      page,
      purpose === 'takeover' || purpose === 'task',
      purpose === 'takeover',
      () => notifyWatchers(agentId),
    );
  }

  /** The page the session works on: the newest tab while browsing. */
  get page() {
    return this.view.current;
  }

  static async open(options: {
    agentId: string;
    site: BrowserSiteRules;
    purpose: BrowserPurpose;
    holder: string;
    signal: AbortSignal;
    agentSessionId?: string;
    intentId?: string | null;
    waitMs?: number;
    /** Submit mode: the approved action. Only a request for this target is published. */
    submission?: BrowserSubmitPlan;
    /**
     * Whether full control may change the site in this session: the agent is live, the work is
     * not a test and outbound actions are not paused. Otherwise the session only reads.
     */
    mayWrite?: boolean;
  }) {
    const { agentId, site, purpose, holder, signal } = options;
    const sessionId = await acquireBrowserLease(agentId, purpose, holder, signal, options.waitMs);
    if (!sessionId) throw new BrowserBusyError();
    // Renew from the moment the lease is held: waiting for a Chromium slot can outlast it.
    let session: BrowserSession | undefined;
    let lost = false;
    const lease = {
      renew: setInterval(() => {
        // A failed renewal is retried on the next tick; the lease outlives a few misses.
        void renewBrowserLease(agentId, sessionId).then(
          (held) => {
            if (held) return;
            lost = true;
            void session?.close(false).catch(() => undefined);
          },
          () => undefined,
        );
      }, 30_000),
    };
    let context: BrowserContext | undefined;
    await slot(signal, purpose).catch(async (error: unknown) => {
      clearInterval(lease.renew);
      await releaseBrowserLease(agentId, sessionId);
      throw error;
    });
    try {
      if (lost) throw new BrowserBusyError();
      const { state, generation } = await openBrowserProfile(agentId);
      const scope = await sessionScope(agentId, site);
      context = await (
        await browser()
      ).newContext({
        viewport,
        locale: 'en-US',
        acceptDownloads: false,
        serviceWorkers: 'block',
        // Orbit fetches worker scripts itself, which the browser's own flag does not cover.
        ignoreHTTPSErrors: Boolean(testNetwork),
        // The open web starts without the agent's sign-ins, so public pages cannot use them.
        storageState: site.key === OPEN_WEB ? undefined : state,
      });
      // An administrator drives a takeover, so its sockets are left alone.
      if (purpose !== 'takeover')
        await guardSockets(context, {
          mayOpen: (url) => session?.socketMayOpen(url) ?? false,
          maySend: async (url) => (await session?.socketMaySend(url)) ?? false,
        });
      const page = await context.newPage();
      const opened = new BrowserSession(
        agentId,
        site,
        purpose,
        sessionId,
        context,
        page,
        {
          agentSessionId: options.agentSessionId,
          intentId: options.intentId,
        },
        signal,
        lease,
        generation,
        scope,
        options.submission,
        options.mayWrite ?? false,
      );
      session = opened;
      await context.route('**/*', (route) => opened.guard(route));
      context.on('response', (response) => void opened.noteRecipient(response.url(), response));
      page.on('download', (download) => void download.cancel());
      context.on('page', (tab) => tab.on('download', (download) => void download.cancel()));
      await opened.view.prepare();
      open.set(agentId, opened);
      notifyWatchers(agentId);
      opened.view.watch(watchers.has(agentId));
      // An administrator drives a takeover, so only the agent's own sessions stop with it.
      if (purpose !== 'takeover') {
        const before = await stopSignals(agentId);
        opened.stopWatch = setInterval(
          () => void opened.closeWhenStopped(before).catch(() => undefined),
          3_000,
        );
      }
      return opened;
    } catch (error) {
      clearInterval(lease.renew);
      await context?.close().catch(() => undefined);
      releaseSlot(purpose);
      await releaseBrowserLease(agentId, sessionId);
      throw error;
    }
  }

  private guard(route: Route) {
    const decided = this.decide(route);
    if (route.request().isNavigationRequest()) this.navigating = decided.catch(() => undefined);
    return decided;
  }

  private async decide(route: Route) {
    const request = route.request();
    const url = request.url();
    const allowed = await browserRequestAllowed(url, this.signal).catch(() => false);
    if (this.purpose === 'takeover')
      return allowed ? route.continue() : route.abort('blockedbyclient');
    const method = request.method();
    const write = isWriteMethod(method);
    const navigation = request.isNavigationRequest();
    const frame = frameOf(request);
    // The first load of a new tab has no frame yet.
    const pageLoad = navigation && !frame?.parentFrame();
    const refuse = () => {
      if (!pageLoad) return route.abort('blockedbyclient');
      this.refusedLoad = write
        ? 'That sends something to the site, which is blocked here. The page stays as it was.'
        : `That leads to ${URL.parse(url)?.hostname ?? 'a page'}, which cannot be opened from here. The page stays as it was.`;
      // Any other refusal would replace the page with Chromium's error page.
      return route.abort('aborted');
    };
    if (!allowed) return refuse();
    // The profile holds every site's cookies, so other sites are neither opened, in any frame,
    // nor written to.
    if ((navigation || write) && this.isOtherSite(url)) return refuse();
    if (pageLoad && !this.mayOpen(url)) return refuse();
    if (
      pageLoad &&
      this.purpose === 'task' &&
      (!frame || (frame.url() === 'about:blank' && frame.page() !== this.firstTab))
    )
      this.openingTab = (
        frame
          ? Promise.resolve(frame.page())
          : this.context.waitForEvent('page', { timeout: NEW_TAB_MS })
      )
        .then((tab) =>
          tab.waitForURL(/^https?:/, { waitUntil: 'domcontentloaded', timeout: NEW_TAB_MS }),
        )
        .catch(() => undefined);
    if (this.site.builtIn) {
      const id = this.site.key as BrowserSiteId;
      if (isPublishRequest(id, url, method)) {
        if (
          !this.armed ||
          this.publishes >= 1 ||
          !this.submission ||
          !requestMatchesPlan(this.submission, url, request.postData() ?? '', this.recipientId)
        )
          return route.abort('blockedbyclient');
        this.publishes++;
        this.publishedRequest = request;
      } else if (write && !this.builtInWriteAllowed(id, request))
        return route.abort('blockedbyclient');
    } else if (write && !(await this.writeAllowed(request))) return refuse();
    if (isWorkerScript(url)) return loadWorkerScript(route);
    return route.continue();
  }

  /**
   * Writes on X and Reddit other than the approved action: requests known to load content, and
   * while logging in whatever is not a change to the account. Log-in checks such as CAPTCHAs
   * write to their own hosts.
   */
  private builtInWriteAllowed(id: BrowserSiteId, request: Request) {
    const url = request.url();
    if (onRulesDomain(this.site, url)) {
      if (isReadRequest(id, url, request.method()) || graphQLRead(request)) return true;
      if (isAccountWrite(id, url, request.method())) return false;
    }
    return this.logInWrites();
  }

  private logInWrites() {
    return this.loggingIn || this.purpose === 'login';
  }

  private isOtherSite(url: string | URL) {
    // The open web holds no sign-ins and writes nothing, so every site is just a public page there.
    if (this.site.key === OPEN_WEB) return false;
    return this.scope.others.some((site) => onRulesDomain(site, url));
  }

  /** Pages of this site, and any public page when the agent may read the open web. */
  private mayOpen(url: string | URL) {
    return onRulesDomain(this.site, url) || this.scope.openWeb;
  }

  /** Whether the agent may make changes freely: an added site's full-control browsing. */
  get canWrite() {
    return this.fullControl;
  }

  /** Whether full control writes here: an added site's own browsing session, allowed to act. */
  private get fullControl() {
    return (
      this.mayWrite &&
      this.site.writeMode === 'full' &&
      this.site.key !== OPEN_WEB &&
      this.purpose === 'task'
    );
  }

  /**
   * Writes on an added site follow its write mode. Read-only writes nothing but its log-in; Ask
   * first sends one request while Orbit clicks the approved control; full control writes from
   * browsing sessions. The open web never writes.
   */
  private async writeAllowed(request: Request) {
    const url = request.url();
    // A GraphQL query reads, though it is sent as a POST: pages load content with it.
    if (this.site.key === OPEN_WEB)
      return (
        graphQLRead(request) ||
        browserSiteIds.some((id) => onSiteDomain(id, url) && isReadRequest(id, url, 'POST'))
      );
    if (this.logInWrites()) return true;
    if (onRulesDomain(this.site, url) && graphQLRead(request)) return true;
    // Only the site's own pages write; a public page opened on the open web stays read-only.
    const from = frameOf(request)?.page().url() ?? this.page.url();
    if (!onRulesDomain(this.site, from) || this.onOtherAgentPage(from)) return false;
    const own = onRulesDomain(this.site, url);
    if (this.fullControl) {
      if (!own) return true;
      // A beacon reports what the page saw. Refusing it keeps analytics from using up the limit.
      if (request.resourceType() === 'ping') return false;
      return this.countWrite();
    }
    if (this.site.writeMode === 'ask' && this.purpose === 'submit' && this.armed) {
      if (!own) return true;
      // A beacon is the page reporting the click, never the action.
      if (request.resourceType() === 'ping') return false;
      if (this.publishes >= 1) {
        this.noteRefusedAfterPublish(url);
        return false;
      }
      // A control in a form sends to the form's target, unless a script stopped the form's own
      // submission and sends the action itself; anything else is the page's own.
      if (this.armedTarget && !samePage(url, this.armedTarget)) {
        if (request.isNavigationRequest() || !(await this.submitScripted())) return false;
        if (this.publishes >= 1) {
          this.noteRefusedAfterPublish(url);
          return false;
        }
      }
      this.publishes++;
      this.publishedRequest = request;
      return true;
    }
    return false;
  }

  /**
   * Let one full-control change through and count it. Orbit cannot tell a change the agent
   * caused from one the page makes by itself, so each counts, and each is checked against the
   * pause and the limits as it leaves.
   */
  private async countWrite() {
    const state = await this.writeState().catch(() => null);
    const reason = state
      ? state.reason
      : 'Orbit could not check whether changes are allowed. Finish with what you found.';
    if (reason || this.closed) {
      this.blockedWrites++;
      this.budgetReason = reason ?? '';
      return false;
    }
    // Changes this session sent while the check ran count too: nothing awaits from here on.
    if (this.recentWrites() >= state!.left) {
      this.blockedWrites++;
      this.budgetReason = state!.spent;
      return false;
    }
    this.writes++;
    this.writeTimes.push(Date.now());
    return true;
  }

  /**
   * WebSockets work only where writing is free: during an added site's log-in and in full
   * control. Orbit cannot tell which message is an approved action, so Ask first has none.
   */
  socketMayOpen(url: string) {
    if (this.closed || this.site.builtIn || this.site.key === OPEN_WEB || this.isOtherSite(url))
      return false;
    if (this.logInWrites()) return true;
    // A socket does not say which tab opened it, so all of them have to be the site's own.
    return (
      this.fullControl &&
      this.context
        .pages()
        .map((tab) => tab.url())
        .every(
          (tab) =>
            !/^https?:/.test(tab) || (onRulesDomain(this.site, tab) && !this.onOtherAgentPage(tab)),
        )
    );
  }

  async socketMaySend(url: string) {
    if (!this.socketMayOpen(url)) return false;
    return this.logInWrites() || !onRulesDomain(this.site, url) || this.countWrite();
  }

  /**
   * A second write to the endpoint that took the first, such as a GraphQL mutation after a
   * query Orbit could not tell apart, means the first may not have been the action. Writes
   * elsewhere, such as analytics, do not.
   */
  private noteRefusedAfterPublish(url: string) {
    const first = this.publishedRequest?.url();
    if (first && samePage(url, first)) this.refusedAfterPublish++;
  }

  /** A page of an account another Orbit agent runs on this site: no writes there. */
  private onOtherAgentPage(url = this.page.url()) {
    if (!this.scope.otherHandles.length) return false;
    const segments = new Set(
      (URL.parse(url)?.pathname ?? '')
        .toLowerCase()
        .split('/')
        .map((segment) => segment.replace(/^@/, '')),
    );
    return this.scope.otherHandles.some((handle) => segments.has(handle.toLowerCase()));
  }

  /** Writes counted since the last call; the agent records them with the step that made them. */
  takeWrites() {
    const writes = this.writes;
    this.writes = 0;
    return writes;
  }

  private submitScripted() {
    return this.page
      .evaluate(
        () =>
          (window as Window & { __orbitSubmit?: Event }).__orbitSubmit?.defaultPrevented === true,
      )
      .catch(() => false);
  }

  private recentWrites() {
    const since = Date.now() - 60 * 60_000;
    this.writeTimes = this.writeTimes.filter((at) => at > since);
    return this.writeTimes.length;
  }

  /**
   * Whether full control may change the site now: only while the site still allows it, the agent
   * is live, outbound actions are not paused and the outbound budget is not spent. `left` is
   * the hour's limit less what the agent's other sessions sent.
   */
  private async writeState(): Promise<{ reason?: string; left: number; spent: string }> {
    const today = new Date().toISOString().slice(0, 10);
    const [[used], [control], [agent], [current], usage] = await Promise.all([
      db()
        .select({
          count: sql<number>`coalesce(sum((${browserSteps.detail}->>'writes')::int), 0)::int`,
        })
        .from(browserSteps)
        .where(
          and(
            eq(browserSteps.agentId, this.agentId),
            eq(browserSteps.site, this.site.key),
            ne(browserSteps.sessionId, this.sessionId),
            gt(browserSteps.createdAt, sql`now() - interval '1 hour'`),
          ),
        ),
      db().select({ paused: controls.paused }).from(controls).where(eq(controls.id, 1)),
      db()
        .select({ lifecycle: agents.lifecycle, budgets: agents.budgets })
        .from(agents)
        .where(eq(agents.id, this.agentId)),
      db()
        .select({
          writeMode: agentBrowserSites.writeMode,
          writesPerHour: agentBrowserSites.writesPerHour,
        })
        .from(agentBrowserSites)
        .where(
          and(
            eq(agentBrowserSites.agentId, this.agentId),
            eq(agentBrowserSites.domain, this.site.key),
          ),
        ),
      db()
        .select({
          period: usageCounters.period,
          start: usageCounters.periodStart,
          sent: usageCounters.outboundActions,
        })
        .from(usageCounters)
        .where(
          and(
            eq(usageCounters.agentId, this.agentId),
            inArray(usageCounters.periodStart, [today, `${today.slice(0, 7)}-01`]),
          ),
        ),
    ]);
    const refuse = (reason: string) => ({ reason, left: 0, spent: reason });
    if ((control?.paused ?? true) || agent?.lifecycle !== 'live')
      return refuse(
        'Outbound actions are paused or the agent is not live, so changes to the site are blocked. Finish with what you found.',
      );
    if (current?.writeMode !== 'full')
      return refuse(
        `${this.site.label} no longer allows this agent to make changes. Finish with what you found.`,
      );
    const budgets = parseBudgets(agent.budgets);
    const sent = (period: string, start: string) =>
      usage.find((row) => row.period === period && row.start === start)?.sent ?? 0;
    if (
      sent('day', today) >= budgets.dailyOutboundActions ||
      sent('month', `${today.slice(0, 7)}-01`) >= budgets.monthlyOutboundActions
    )
      return refuse(
        'This agent used its outbound action budget, so changes to the site are blocked. Finish with what you found.',
      );
    return {
      left: Math.max(0, current.writesPerHour - (used?.count ?? 0)),
      spent: `This agent made ${current.writesPerHour} changes on ${this.site.label} in the last hour. Finish, and act again later.`,
    };
  }

  /**
   * Close the session once the workspace or the agent is paused or stopped. A session opened
   * while outbound was already paused only reads, so it may finish.
   */
  private async closeWhenStopped(before: { paused: boolean; halted: boolean }) {
    const now = await stopSignals(this.agentId);
    if ((now.paused && !before.paused) || (now.halted && !before.halted)) {
      this.stopped = true;
      await this.close();
    } else Object.assign(before, now);
  }

  /**
   * Run an input the agent asked for. In full control, a change to the site it causes that is
   * refused fails the step. A quiet input, such as Escape, has its refused changes dropped
   * without failing.
   */
  private async acting(run: () => Promise<void>, quiet = false) {
    this.blockedWrites = 0;
    this.refusedLoad = undefined;
    const { page } = this;
    await run();
    // A refused link can leave its new tab behind, empty.
    if (this.refusedLoad && this.page !== page && !/^https?:/.test(this.page.url()))
      await this.page.close();
    if (this.fullControl && this.blockedWrites && !quiet)
      throw new BrowserSessionError(this.budgetReason);
    if (this.refusedLoad && !quiet) throw new BrowserSessionError(this.refusedLoad);
  }

  get published() {
    return this.publishes;
  }

  async goto(value: string) {
    const url = URL.parse(value);
    if (url && this.isOtherSite(url))
      throw new BrowserSessionError(
        `${url.hostname} is another of this agent’s sites. Use a browser task for that site.`,
      );
    if (!url || !this.mayOpen(url))
      throw new BrowserSessionError(`Only ${this.site.label} pages can be opened.`);
    // When a site answers with an error and no page, some Chromium builds fail the load and
    // others show a blank page. Either way the status is only on the response.
    let status: number | undefined;
    const note = (response: Response) => {
      const request = response.request();
      if (request.isNavigationRequest() && request.frame() === this.page.mainFrame())
        status = response.status();
    };
    this.page.on('response', note);
    const name = onRulesDomain(this.site, url) ? this.site.label : url.hostname;
    try {
      await this.page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    } catch (error) {
      const failure = error instanceof Error && pageLoadFailure(name, status, error);
      if (!failure) throw error;
      // Chromium then opens its own error page, which would interrupt the next page opened.
      await this.page.waitForURL(/^chrome-error:/, { timeout: 1000 }).catch(() => undefined);
      throw new BrowserPageError(failure.message, failure.refused);
    } finally {
      this.page.off('response', note);
    }
    await this.settle();
    const failure = pageLoadFailure(name, status);
    if (failure && (await this.page.evaluate(() => !document.body?.innerText.trim())))
      throw new BrowserPageError(failure.message, failure.refused);
  }

  async settle() {
    await this.navigating;
    await this.openingTab;
    this.openingTab = undefined;
    await this.page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => undefined);
  }

  async observe() {
    const { page } = this;
    const after = this.takeRefs(PAGE_CONTROLS);
    const observed = await page.evaluate(observeScript, {
      after,
      limit: PAGE_CONTROLS,
      captchaFrames,
    });
    this.lastRef = Math.max(after, ...observed.elements.map(({ ref }) => ref));
    const { embedded, captcha } = await this.observeFrames(page);
    this.frames.clear();
    for (const { frame, elements } of embedded)
      for (const { ref } of elements) this.frames.set(ref, frame);
    this.observed = {
      ...observed,
      elements: [
        ...observed.elements,
        ...embedded.flatMap(({ elements }) =>
          elements.map((element) => ({ ...element, embedded: true as const })),
        ),
      ],
      omitted: embedded.reduce((sum, { omitted }) => sum + omitted, observed.omitted),
      embeddedText: embedded
        .map(({ text }) => text.slice(0, FRAME_TEXT).trim())
        .filter(Boolean)
        .join('\n'),
      challenge: observed.challenge || captcha || embedded.some(({ challenge }) => challenge),
      hasSession: await this.hasSessionCookie(),
    };
    return this.observed;
  }

  /** Set numbers aside for a reading, even one that does not answer in time. */
  private takeRefs(count: number) {
    const after = this.lastRef;
    this.lastRef += count;
    return after;
  }

  /** What the page's visible frames show. A frame that does not answer in time is left out. */
  private async observeFrames(page: Page) {
    const until = Date.now() + FRAMES_MS;
    const shown = await Promise.all(
      page
        .frames()
        .filter((frame) => frame.parentFrame())
        .map(async (frame) => ({
          frame,
          shows: await inTime(frameShows(frame), FRAMES_SHOWN_MS),
        })),
    );
    const read = await Promise.all(
      shown
        .filter(({ frame, shows }) => shows === 'content' && this.mayUseFrame(frame))
        .slice(0, MAX_FRAMES)
        .map(async ({ frame }) => {
          const seen = await inTime(
            frame.evaluate(observeScript, {
              after: this.takeRefs(FRAME_CONTROLS),
              limit: FRAME_CONTROLS,
              captchaFrames,
            }),
            until - Date.now(),
          );
          return seen && { ...seen, frame };
        }),
    );
    return {
      embedded: read.filter((seen) => seen !== undefined),
      captcha: shown.some(({ shows }) => shows === 'captcha'),
    };
  }

  /**
   * Embedded frames the agent works in: the site's own, as the write rules and log-in values are
   * the site's too. On the open web, which never writes, any frame.
   */
  private mayUseFrame(frame: Frame) {
    // A frame without an address of its own shows what the page around it wrote.
    let source: Frame | null = frame;
    while (source && /^about:/.test(source.url())) source = source.parentFrame();
    const url = source?.url() ?? '';
    if (!/^https?:/.test(url)) return false;
    if (this.site.key === OPEN_WEB) return true;
    return onRulesDomain(this.site, url) && !this.onOtherAgentPage(url);
  }

  /** More of the page's text than an observation shows, from a position in it. */
  readText(from: number) {
    return this.page.evaluate((start) => {
      const text = (document.body?.innerText ?? '').replace(/\n{3,}/g, '\n\n');
      return { text: text.slice(start, start + 12_000), length: text.length };
    }, from);
  }

  /** The page before this one, or the tab before it when this tab has none. */
  async back() {
    const { page } = this;
    const url = page.url();
    await this.acting(async () => {
      await page.goBack({ waitUntil: 'domcontentloaded', timeout: 30_000 });
      if (page.url() !== url && page.url() !== 'about:blank') return this.settle();
      if (this.context.pages().length > 1) return page.close();
      if (page.url() !== url)
        await page.goForward({ waitUntil: 'domcontentloaded', timeout: 30_000 });
      throw new BrowserSessionError('There is no earlier page.');
    });
  }

  /** Pick an option of a drop-down list. What the page then sends meets the usual guards. */
  async choose(ref: number, option: string) {
    const { element, locator } = this.element(ref);
    if (element.role !== 'select')
      throw new BrowserSessionError('That is not a drop-down list. Click it instead.');
    await this.acting(async () => {
      await locator.selectOption({ label: option }, { timeout: 5000 }).catch(() => {
        throw new BrowserSessionError('The list has no such option. Use its exact wording.');
      });
      await this.page.waitForTimeout(300);
      await this.settle();
    });
  }

  private async hasSessionCookie() {
    const site = this.site.builtIn;
    if (!site?.sessionCookie) return false;
    const { sessionCookie } = site;
    const cookies = await this.context.cookies(site.home);
    return cookies.some(({ name, value }) => name === sessionCookie && value !== '');
  }

  private element(ref: number) {
    const element = this.observed?.elements.find((entry) => entry.ref === ref);
    if (!element) throw new BrowserSessionError('Observe the page again; that element is gone.');
    const frame = this.frames.get(ref);
    return {
      element,
      frame,
      locator: (frame ?? this.page).locator(`[data-orbit-ref="${ref}"]`).first(),
    };
  }

  private publishesOnClick(element: PageElement) {
    // Added sites have no known publishing controls; their network guard decides.
    if (!this.site.builtIn) return false;
    const id = this.site.key as BrowserSiteId;
    // X labels the button that only opens the composer "Post".
    if (element.testId === 'SideNav_NewTweet_Button') return false;
    return (
      isPublishControl(id, element.label) ||
      /^(?:like|unlike|retweet|unretweet|tweetButton|tweetButtonInline|dmComposerSendButton|confirmationSheetConfirm|.*-follow|.*-unfollow)$/.test(
        element.testId ?? '',
      )
    );
  }

  /** Run the agent's own log-in inside a browsing or submit session. */
  async duringLogin<T>(work: () => Promise<T>) {
    this.loggingIn = true;
    try {
      return await work();
    } finally {
      this.loggingIn = false;
    }
  }

  async click(ref: number) {
    const { element, locator } = this.element(ref);
    if (this.purpose !== 'takeover' && !this.loggingIn && this.publishesOnClick(element))
      throw new BrowserSessionError(
        this.purpose === 'submit'
          ? 'Do not click the publishing control. Call ready with its number instead.'
          : 'Browsing cannot publish. Use browser.submit for posts, replies, likes, follows and messages.',
      );
    await this.acting(async () => {
      await using(locator, (control) => control.click({ timeout: 10_000 }));
      // Let requests the click starts reach the guard, so its writes count with this step.
      await this.page.waitForTimeout(300);
      await this.settle();
    });
  }

  /** Whether an observed element is in an embedded frame, where nothing is published from. */
  isEmbedded(ref: number) {
    return this.element(ref).frame !== undefined;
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
    | { sent: false; error: string }
    | { sent: true; ok: boolean; status: number; body: unknown; error?: string }
  > {
    if (this.purpose !== 'submit' || this.publishes || !this.submission)
      return { sent: false, error: 'This session cannot publish.' };
    if (!this.site.builtIn && this.site.writeMode !== 'ask')
      return { sent: false, error: `${this.site.label} no longer allows approved actions.` };
    const { element, frame, locator } = this.element(ref);
    // The page's address is what was approved, and says nothing about a frame in it.
    if (frame) return { sent: false, error: 'A control in an embedded frame cannot publish.' };
    if (this.site.builtIn && !this.publishesOnClick(element))
      return { sent: false, error: 'The prepared control no longer publishes.' };
    if (!this.onApprovedTarget())
      return { sent: false, error: 'The prepared action does not match the approved target.' };
    const plan = this.submission;
    if (plan.site === 'x' && (plan.kind === 'follow' || plan.kind === 'dm') && !this.recipientId)
      return {
        sent: false,
        error: `Open @${plan.handle}’s profile first, so Orbit can confirm who receives this.`,
      };
    this.armedTarget = this.site.builtIn ? null : await formTarget(locator);
    if (this.armedTarget) await watchSubmit(this.page);
    this.refusedAfterPublish = 0;
    this.armed = true;
    try {
      const response = this.page.waitForResponse(
        (candidate) =>
          this.publishedRequest !== undefined && candidate.request() === this.publishedRequest,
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
        if (!this.publishes)
          return {
            sent: false,
            error: 'The site did not send the action, or it was not for the approved target.',
          };
      }
      const result = await response;
      const body: unknown = await result.json().catch(() => null);
      await this.settle();
      const status = result.status();
      let ok = result.ok();
      if (status >= 300 && status < 400) {
        // A form post that redirects (Post/Redirect/Get) was accepted, unless the site sent it
        // elsewhere or to its log-in, as it does when the session expired.
        const location = URL.parse((await result.headerValue('location')) ?? '', result.url());
        ok =
          location !== null &&
          onRulesDomain(this.site, location) &&
          !this.isLogInPage(location) &&
          !(await this.page
            .locator('input[type="password"]')
            .first()
            .isVisible()
            .catch(() => false));
      }
      // The click sent more than one change, so the one let through may not be the action:
      // the site got a request, but whether the action happened is not known.
      if (ok && this.refusedAfterPublish)
        return {
          sent: true,
          ok: false,
          status,
          body,
          error: `${this.site.label} sent more than one change for this action, and Orbit let only the first through. Check the site before trying again.`,
        };
      return { sent: true, ok, status, body };
    } finally {
      this.armed = false;
    }
  }

  private isLogInPage(url: URL) {
    return (
      (this.site.login !== null && samePage(url.href, this.site.login)) ||
      logInPath.test(url.pathname)
    );
  }

  /** Remember X's id for the approved account when the site looks the profile up. */
  private async noteRecipient(url: string, response: { json: () => Promise<unknown> }) {
    const plan = this.submission;
    if (plan?.site !== 'x' || (plan.kind !== 'follow' && plan.kind !== 'dm') || this.recipientId)
      return;
    const parsed = URL.parse(url);
    if (!parsed || !onSiteDomain('x', parsed) || !/\/UserByScreenName$/.test(parsed.pathname))
      return;
    let screenName: unknown;
    try {
      screenName = (
        JSON.parse(parsed.searchParams.get('variables') ?? '{}') as {
          screen_name?: unknown;
        }
      ).screen_name;
    } catch {
      return;
    }
    if (typeof screenName !== 'string' || normalizeHandle(screenName) !== plan.handle) return;
    const body = (await response.json().catch(() => null)) as {
      data?: { user?: { result?: { rest_id?: unknown } } };
    } | null;
    const id = body?.data?.user?.result?.rest_id;
    if (typeof id === 'string' && /^\d{1,25}$/.test(id)) this.recipientId = id;
  }

  /**
   * An added site's action happens on the page the administrator approved. Follows: the page
   * must be the approved account's before Orbit clicks.
   */
  private onApprovedTarget() {
    const plan = this.submission!;
    if (!this.site.builtIn)
      return (
        onRulesDomain(this.site, this.page.url()) &&
        !this.onOtherAgentPage() &&
        samePage(this.page.url(), plan.url, true)
      );
    if (plan.kind !== 'follow') return true;
    const handle = normalizeHandle(plan.handle ?? '');
    if (!handle) return false;
    const path = URL.parse(this.page.url())?.pathname.toLowerCase().replace(/\/$/, '') ?? '';
    const accepted =
      plan.site === 'x'
        ? [`/${handle}`]
        : handle.startsWith('r/')
          ? [`/${handle}`]
          : [`/user/${handle}`, `/u/${handle}`];
    return accepted.includes(path);
  }

  /** X and Reddit: free text only into search fields; the rest must be an approved submission. */
  async typeSearch(ref: number, text: string) {
    const { element, locator } = this.element(ref);
    if (
      !/searchbox|input:search|input:text|textbox/.test(element.role) ||
      !searchField.test(element.label + ' ' + (element.testId ?? ''))
    )
      throw new BrowserSessionError('Free text can only be typed into a search field.');
    await using(locator, (field) => field.fill(text.slice(0, 200), { timeout: 10_000 }));
  }

  /**
   * Any field but a password, outside X and Reddit. Filters and forms need it to be read at all;
   * whether the page may send what was typed is up to the network guard.
   */
  async typeText(ref: number, text: string) {
    if (this.site.builtIn || this.purpose !== 'task')
      throw new BrowserSessionError('Free text can only be typed into a search field here.');
    const { element, locator } = this.element(ref);
    if (element.role === 'input:password')
      throw new BrowserSessionError('Passwords are typed only by log-in, with type_secret.');
    // Typing can make the page save or send; those requests are the agent's changes.
    await this.acting(async () => {
      await using(locator, (field) => field.fill(text.slice(0, 5000), { timeout: 10_000 }));
      await this.page.waitForTimeout(300);
      await this.settle();
    });
  }

  async typeApproved(ref: number, text: string) {
    if (this.purpose !== 'submit')
      throw new BrowserSessionError('Approved text is typed only when carrying out a submission.');
    const { locator } = this.element(ref);
    await using(locator, (field) => field.click({ timeout: 10_000 }));
    await this.page.keyboard.insertText(text);
  }

  /**
   * Types a stored log-in value, only on the site's registered domain and only into a field of
   * its kind: a password never lands in a search box or a URL the model reads back.
   */
  async typeSecret(ref: number, value: string, kind: 'username' | 'password' | 'code') {
    if (this.site.key === OPEN_WEB || !onRulesDomain(this.site, this.page.url()))
      throw new BrowserSessionError(
        `Secrets are typed only on ${this.site.domains.join(' or ') || 'the site’s own pages'}.`,
      );
    const { element, frame, locator } = this.element(ref);
    if (frame && !onRulesDomain(this.site, frame.url()))
      throw new BrowserSessionError('Secrets are typed only on the site’s own pages.');
    const search =
      element.role === 'input:search' ||
      element.role === 'searchbox' ||
      searchField.test(`${element.label} ${element.testId ?? ''}`);
    const fits =
      kind === 'password'
        ? element.role === 'input:password'
        : /^(?:input:(?:text|email|tel|number)|textbox)$/.test(element.role);
    if (search || !fits)
      throw new BrowserSessionError(
        kind === 'password'
          ? 'Choose the password field for the password.'
          : 'Choose the sign-in field for this value, not a search or password field.',
      );
    // Text typed into anything but a real field is page text, which the model reads.
    let real = false;
    await using(locator, async (field) => {
      real = await field.evaluate(
        (node) => node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement,
        undefined,
        { timeout: 5000 },
      );
    });
    if (!real) throw new BrowserSessionError('Stored log-in values go only into real form fields.');
    await using(locator, (field) => field.fill(value, { timeout: 10_000 }));
  }

  async press(key: BrowserKey) {
    if (key === 'Enter' && (this.loggingIn || this.purpose === 'login')) {
      const focused = await this.focusedField();
      if (searchField.test(focused))
        throw new BrowserSessionError('Do not search while logging in.');
    }
    if (
      key === 'Enter' &&
      !this.loggingIn &&
      this.purpose !== 'submit' &&
      this.purpose !== 'login' &&
      this.purpose !== 'takeover' &&
      this.site.builtIn
    ) {
      const focused = await this.focusedField();
      if (!searchField.test(focused))
        throw new BrowserSessionError('Enter can only submit a search while browsing.');
    }
    const press = async () => {
      await this.page.keyboard.press(key);
      await this.page.waitForTimeout(300);
      await this.settle();
    };
    // Any key can submit or blur a field that saves, so each press counts its changes. Escape
    // only closes things: what it would send past the limit is dropped without failing.
    await this.acting(press, key === 'Escape');
  }

  private focusedField() {
    return this.page.evaluate(() => {
      const node = document.activeElement as HTMLElement | null;
      return `${node?.getAttribute('aria-label') ?? ''} ${node?.getAttribute('placeholder') ?? ''} ${node?.getAttribute('data-testid') ?? ''} ${node?.getAttribute('name') ?? ''} ${node?.getAttribute('type') === 'search' ? 'search' : ''}`;
    });
  }

  async scroll(direction: 'down' | 'up') {
    await this.page.mouse.wheel(0, direction === 'down' ? 800 : -800);
    await this.page.waitForTimeout(800);
  }

  /** Close the agent's session so an administrator can take over, keeping its log-ins. */
  async interrupt() {
    if (this.purpose === 'submit')
      throw new BrowserSessionError(
        'The agent is carrying out an approved action. Take over when it finishes.',
      );
    this.interrupted = true;
    await this.close(true);
  }

  /** An administrator's input during takeover, in order. */
  async takeoverInput(events: readonly TakeoverEvent[]) {
    if (this.purpose !== 'takeover')
      throw new BrowserSessionError('Only an administrator takeover accepts direct input.');
    const reply: TakeoverReply = {};
    for (const event of events) {
      const answer = await this.view.input(event, (url) => browserRequestAllowed(url, this.signal));
      if (!answer) throw new BrowserSessionError('Orbit’s browser opens only public web pages.');
      Object.assign(reply, answer);
    }
    return reply;
  }

  get closedReason() {
    if (this.interrupted) return 'An administrator took over the browser. Try again later.';
    return this.stopped
      ? 'Outbound actions or the agent were paused or stopped, so Orbit closed the browser.'
      : 'The browser session ended.';
  }

  get isClosed() {
    return this.closed;
  }

  /** Save a step and its screenshot for replay. */
  async record(action: string, detail: Record<string, unknown> = {}) {
    const step = ++this.step;
    const jpeg = await this.page
      .screenshot({ type: 'jpeg', quality: 60, timeout: 10_000 })
      .catch(() => undefined);
    let screenshotKey: string | null = null;
    if (jpeg && storageConfigured()) {
      screenshotKey = `agents/${this.agentId}/browser/${this.sessionId}/${step}.jpg`;
      await putObject(screenshotKey, jpeg, 'image/jpeg').catch(() => {
        screenshotKey = null;
      });
    }
    const writes = typeof detail.writes === 'number' ? detail.writes : 0;
    await db().transaction(async (tx) => {
      await tx.insert(browserSteps).values({
        agentId: this.agentId,
        sessionId: this.sessionId,
        agentSessionId: this.owner.agentSessionId ?? null,
        intentId: this.owner.intentId ?? null,
        site: this.site.key,
        purpose: this.purpose,
        step,
        action,
        detail,
        url: this.page.url().slice(0, 2048),
        screenshotKey,
      });
      if (!writes) return;
      // One step is one outbound action, however many requests the site needed for it.
      await recordOutboundUsage(tx, this.agentId);
      await tx.insert(policyDecisions).values({
        agentId: this.agentId,
        sessionId: this.owner.agentSessionId ?? null,
        actionType: BROWSER_WRITE,
        decision: 'allow',
        reasons: [
          `Full control on ${this.site.label}: ${action} sent ${writes} ${writes === 1 ? 'change' : 'changes'}.`,
        ],
        intentId: this.owner.intentId ?? null,
        actor: this.owner.agentSessionId
          ? `session:${this.owner.agentSessionId}`
          : 'system:browser',
      });
    });
  }

  /** Close the session; save the profile unless the session ended in an unknown state. */
  async close(save = true) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.lease.renew);
    clearInterval(this.stopWatch);
    try {
      // Changes the page sent after the last step still count against the limits.
      const writes = this.takeWrites();
      if (writes) await this.record('close', { writes }).catch(() => undefined);
      // The open web started without the agent's sign-ins; saving it would drop them.
      if (save && this.site.key !== OPEN_WEB) {
        const state = await this.context.storageState();
        await saveBrowserProfile(this.agentId, state, this.generation);
      }
    } finally {
      await this.context.close().catch(() => undefined);
      releaseSlot(this.purpose);
      if (open.get(this.agentId) === this) open.delete(this.agentId);
      this.view.close();
      notifyWatchers(this.agentId);
      await releaseBrowserLease(this.agentId, this.sessionId);
    }
  }

  async saveProfile() {
    if (this.site.key === OPEN_WEB) return;
    const state = await this.context.storageState();
    // A session that closed meanwhile saved a newer state itself.
    if (this.closed) return;
    await saveBrowserProfile(this.agentId, state, this.generation);
  }
}
