import type { BrowserContext, CDPSession, Page } from 'playwright-core';

import {
  addressUrl,
  type BrowserTabState,
  browserViewport,
  type TakeoverEvent,
  type TakeoverReply,
} from '@/lib/browser/takeover';

/** The selected text, except in a password field. */
const selectedText = () => {
  const field = document.activeElement;
  if (
    field instanceof HTMLTextAreaElement ||
    (field instanceof HTMLInputElement && field.type !== 'password')
  )
    return field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0);
  return getSelection()?.toString() ?? '';
};

const cursorAt = ([x, y]: readonly [number, number]) => {
  const node = document.elementFromPoint(x, y);
  return node ? getComputedStyle(node).cursor : 'auto';
};

/** Only the pointer's keyword: a `url()` image would load in the administrator's own browser. */
export function cursorKeyword(value: unknown) {
  const keyword = typeof value === 'string' ? value.split(',').at(-1)!.trim() : '';
  return /^[a-z-]{1,20}$/.test(keyword) ? keyword : 'auto';
}

/**
 * A drop-down list is a system window that Chromium's frames leave out. This has Chromium draw it
 * in the page, where the administrator can see it.
 */
const drawListsInPage = () => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(
    ':where(select:not([multiple], [size])), ::picker(select) { appearance: base-select; }',
  );
  document.adoptedStyleSheets.push(sheet);
};

const MAX_AGENT_TABS = 5;

/** What an administrator sees of a session: its tabs, and Chromium's own frames of the open one. */
export class BrowserView {
  /** The latest frame, as base64 JPEG. */
  frame?: string;
  tabs: BrowserTabState[] = [];
  back = false;
  forward = false;
  private wanted = false;
  private closed = false;
  private screencast?: { page: Page; cdp: CDPSession };
  private queue: Promise<void> = Promise.resolve();
  private readonly ids = new WeakMap<Page, number>();
  private lastId = 0;

  constructor(
    private readonly context: BrowserContext,
    private page: Page,
    /** Browsing and a takeover follow the tabs sites open; an approved action stays on its page. */
    private readonly followsTabs: boolean,
    private readonly takeover: boolean,
    private readonly onChange: () => void,
  ) {
    this.track(page);
    if (followsTabs)
      context.on('page', (opened) => {
        this.track(opened);
        this.select(opened);
        if (takeover) return;
        // A site that keeps opening tabs must not use up the worker's memory.
        const tabs = context.pages().filter((tab) => tab !== opened);
        for (const tab of tabs.slice(0, Math.max(0, tabs.length + 1 - MAX_AGENT_TABS)))
          void tab.close().catch(() => undefined);
      });
  }

  /** The open tab. */
  get current() {
    return this.page;
  }

  private track(page: Page) {
    this.ids.set(page, ++this.lastId);
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) this.sync();
    });
    page.on('domcontentloaded', () => this.sync());
    page.on('load', () => this.sync());
    page.on('close', () => {
      const next = this.context.pages().at(-1);
      if (this.page === page && next) this.select(next);
      else this.sync();
    });
  }

  private select(page: Page) {
    this.page = page;
    void page.bringToFront().catch(() => undefined);
    this.sync();
  }

  /** Prepare pages for an administrator to use; call before the first one loads. */
  async prepare() {
    if (this.takeover) await this.context.addInitScript(drawListsInPage);
  }

  /** Chromium sends frames only while someone watches. */
  watch(wanted: boolean) {
    this.wanted = wanted;
    this.sync();
  }

  close() {
    this.closed = true;
    this.frame = undefined;
    this.sync();
  }

  private sync() {
    // A closing page takes its frames with it; the browser work must not fail over them.
    this.queue = this.queue.then(() => this.update()).catch(() => undefined);
  }

  private async update() {
    const { page } = this;
    const wanted = this.wanted && !this.closed;
    if (this.screencast && (!wanted || this.screencast.page !== page)) {
      const { cdp } = this.screencast;
      this.screencast = undefined;
      await cdp.detach().catch(() => undefined);
    }
    if (!wanted) {
      this.frame = undefined;
      return;
    }
    this.screencast ??= await this.startScreencast(page);
    const history = await this.screencast.cdp.send('Page.getNavigationHistory');
    this.back = history.currentIndex > 0;
    this.forward = history.currentIndex < history.entries.length - 1;
    const pages = this.followsTabs ? this.context.pages() : [page];
    this.tabs = await Promise.all(
      pages.map(async (tab) => ({
        id: this.ids.get(tab) ?? 0,
        url: tab.url(),
        // A page still loading may not answer; its next event asks again.
        title: await Promise.race([
          tab.title().catch(() => ''),
          new Promise<string>((resolve) => setTimeout(resolve, 500, '')),
        ]),
        active: tab === page,
      })),
    );
    this.onChange();
  }

  private async startScreencast(page: Page) {
    const cdp = await this.context.newCDPSession(page);
    cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
      // Chromium sends the next frame only after this one is acknowledged.
      void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined);
      if (this.closed || this.page !== page) return;
      this.frame = data;
      this.onChange();
    });
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 70,
      maxWidth: browserViewport.width,
      maxHeight: browserViewport.height,
    });
    return { page, cdp };
  }

  /** Carry out one of the administrator's inputs in the open tab. */
  async input(event: TakeoverEvent, allowed: (url: string) => Promise<boolean>) {
    const { page } = this;
    const reply: TakeoverReply = {};
    // Navigation is not waited for: the stream shows its progress, and Chromium's own error page.
    const opening = { waitUntil: 'commit' as const };
    switch (event.type) {
      case 'move':
        await page.mouse.move(event.x, event.y);
        break;
      case 'down':
      case 'up':
        await page.mouse.move(event.x, event.y);
        await page.mouse[event.type]({ button: event.button, clickCount: event.clicks });
        break;
      case 'wheel':
        await page.mouse.move(event.x, event.y);
        await page.mouse.wheel(event.dx, event.dy);
        break;
      case 'text':
        // One character is a key press, which pages listen for; more is a paste.
        if ([...event.text].length === 1) await page.keyboard.type(event.text);
        else await page.keyboard.insertText(event.text);
        break;
      case 'key':
        await page.keyboard.press(event.key);
        break;
      case 'copy':
        reply.copied = (await page.evaluate(selectedText)).slice(0, 100_000);
        break;
      case 'open': {
        const url = addressUrl(event.address);
        if (!(await allowed(url))) return null;
        void page.goto(url, opening).catch(() => undefined);
        break;
      }
      case 'back':
        void page.goBack(opening).catch(() => undefined);
        break;
      case 'forward':
        void page.goForward(opening).catch(() => undefined);
        break;
      case 'reload':
        void page.reload(opening).catch(() => undefined);
        break;
      case 'select-tab':
      case 'close-tab': {
        const pages = this.context.pages();
        const tab = pages.find((entry) => this.ids.get(entry) === event.tab);
        if (!tab) break;
        if (event.type === 'select-tab') this.select(tab);
        else if (pages.length > 1) await tab.close();
      }
    }
    if ('x' in event) {
      const cursor = await Promise.race([
        page.evaluate(cursorAt, [event.x, event.y] as const).catch(() => undefined),
        new Promise<undefined>((resolve) => setTimeout(resolve, 200)),
      ]);
      // A page too busy to answer leaves the pointer as it was.
      if (cursor !== undefined) reply.cursor = cursorKeyword(cursor);
    }
    return reply;
  }
}
