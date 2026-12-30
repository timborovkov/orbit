import type { z } from 'zod';

import { onRulesDomain, OPEN_WEB } from '@/lib/browser/sites';
import {
  type BrowserLiveStatus,
  type TakeoverEvent,
  takeoverInputSchema,
  takeoverStartSchema,
} from '@/lib/browser/takeover';
import { looksLoggedIn } from '@/lib/runtime/browser/agent';
import { verifyBrowserLiveToken } from '@/lib/runtime/browser/live-token';
import {
  BrowserSession,
  BrowserSessionError,
  openSession,
  watchBrowser,
} from '@/lib/runtime/browser/session';
import {
  loadBrowserAccount,
  resolveBrowserSite,
  setBrowserAccountStatus,
} from '@/lib/runtime/browser/store';

const takeoverIdleMs = 10 * 60_000;
const takeovers = new Map<
  string,
  { session: BrowserSession; idle: ReturnType<typeof setTimeout> }
>();

function touch(agentId: string) {
  const entry = takeovers.get(agentId);
  if (!entry) return;
  clearTimeout(entry.idle);
  entry.idle = setTimeout(() => void stopTakeover(agentId), takeoverIdleMs);
}

function browserLiveStatus(agentId: string): BrowserLiveStatus {
  const session = openSession(agentId);
  if (!session) return { session: null };
  const { tabs, back, forward } = session.view;
  return { session: { purpose: session.purpose, site: session.site.key, tabs, back, forward } };
}

/**
 * Open a takeover session from the saved profile. Taking over the site the agent is working on
 * ends its session and opens the page it was on; other work is given a moment to finish.
 */
async function startTakeover(agentId: string, input: z.infer<typeof takeoverStartSchema>) {
  const existing = takeovers.get(agentId);
  // A takeover whose session closed on its own (a lost lease) no longer blocks a new one.
  if (existing && !existing.session.isClosed) return browserLiveStatus(agentId);
  if (existing) forget(agentId);
  const site = await resolveBrowserSite(agentId, input.site);
  if (!site?.home || site.key === OPEN_WEB)
    throw new BrowserSessionError(`${input.site} is not one of this agent’s sites.`);
  // An added site can be taken over without a stored account, so an administrator can log in.
  if (site.builtIn && !(await loadBrowserAccount(agentId, site.key)))
    throw new BrowserSessionError(`This agent has no ${site.label} account.`);
  let start = site.home;
  const working = openSession(agentId);
  if (working && working.purpose !== 'takeover' && working.site.key === site.key) {
    const current = working.page.url();
    await working.interrupt();
    if (onRulesDomain(site, current)) start = current;
  }
  const session = await BrowserSession.open({
    agentId,
    site,
    purpose: 'takeover',
    holder: `admin:${input.admin}`,
    signal: new AbortController().signal,
    waitMs: 15_000,
  });
  takeovers.set(agentId, { session, idle: setTimeout(() => undefined, 0) });
  touch(agentId);
  try {
    await session.goto(start);
    await session.record('takeover started', { admin: input.admin });
  } catch (error) {
    // Nothing was handed over yet: release the lease and the browser slot now.
    forget(agentId);
    await session.close(false);
    throw error;
  }
  return browserLiveStatus(agentId);
}

function forget(agentId: string) {
  const entry = takeovers.get(agentId);
  if (!entry) return;
  takeovers.delete(agentId);
  clearTimeout(entry.idle);
}

async function takeoverInput(agentId: string, events: TakeoverEvent[]) {
  const entry = takeovers.get(agentId);
  if (!entry || entry.session.isClosed) throw new BrowserSessionError('No takeover is open.');
  touch(agentId);
  return entry.session.takeoverInput(events);
}

/**
 * Hand back: save the profile and let the agent continue on its own. A takeover that just ends,
 * idle or with the worker, resumes a paused log-in only when the administrator had signed in.
 */
async function stopTakeover(agentId: string, handedBack = false) {
  const entry = takeovers.get(agentId);
  if (!entry) return;
  forget(agentId);
  const { session } = entry;
  // A page whose script hangs never answers; it must not keep the browser or a shutdown waiting.
  const page = handedBack
    ? undefined
    : await Promise.race([
        session.observe().catch(() => undefined),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 3000)),
      ]);
  await session.record('takeover handed back').catch(() => undefined);
  await session.close(true);
  const account = await loadBrowserAccount(agentId, session.site.key);
  const resumes =
    handedBack ||
    account?.status !== 'rejected' ||
    (page && looksLoggedIn(session.site, page, account));
  if (account && resumes)
    await setBrowserAccountStatus(account, 'unknown', 'Handed back by an administrator.');
}

export async function stopAllTakeovers() {
  await Promise.all([...takeovers.keys()].map((agentId) => stopTakeover(agentId)));
}

const heartbeatMs = 5_000;
/** The web service checks the administrator's session only when a stream opens, so none lasts. */
const streamMs = 5 * 60_000;

/** The agent's browser as server-sent events: `status` when a session changes, then `frame`s. */
function browserLiveStream(agentId: string, signal: AbortSignal) {
  const encoder = new TextEncoder();
  let stop = () => {};
  let flush = () => {};
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        let sentStatus = '';
        let sentFrame: string | undefined;
        const send = (text: string) => controller.enqueue(encoder.encode(text));
        flush = () => {
          const status = JSON.stringify(browserLiveStatus(agentId));
          if (status !== sentStatus) {
            sentStatus = status;
            send(`event: status\ndata: ${status}\n\n`);
          }
          // A slow viewer skips to the newest frame instead of falling behind.
          const frame = openSession(agentId)?.view.frame;
          if (!openSession(agentId)) sentFrame = undefined;
          if (!frame || frame === sentFrame || (controller.desiredSize ?? 0) <= 0) return;
          sentFrame = frame;
          send(`event: frame\ndata: ${frame}\n\n`);
        };
        const unwatch = watchBrowser(agentId, () => flush());
        const heartbeat = setInterval(() => send(': \n\n'), heartbeatMs);
        const end = setTimeout(() => {
          stop();
          controller.close();
        }, streamMs);
        const aborted = () => {
          stop();
          controller.close();
        };
        stop = () => {
          stop = () => {};
          flush = () => {};
          unwatch();
          clearInterval(heartbeat);
          clearTimeout(end);
          signal.removeEventListener('abort', aborted);
        };
        signal.addEventListener('abort', aborted);
        flush();
      },
      pull: () => flush(),
      cancel: () => stop(),
    },
    new ByteLengthQueuingStrategy({ highWaterMark: 512 * 1024 }),
  );
  return new Response(body, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store, no-transform' },
  });
}

const route = /^\/agents\/([0-9a-f-]{36})\/(stream|takeover|takeover\/input)$/;

/** The worker's private live-view endpoint. Every request needs a token for its agent. */
export async function handleBrowserLiveRequest(request: Request) {
  const match = route.exec(new URL(request.url).pathname);
  if (!match) return new Response(null, { status: 404 });
  const [, agentId, path] = match;
  const target = { agentId, method: request.method, path };
  if (!verifyBrowserLiveToken(target, request.headers.get('x-orbit-live-token')))
    return new Response(null, { status: 401 });
  try {
    if (path === 'stream' && request.method === 'GET')
      return browserLiveStream(agentId, request.signal);
    if (path === 'takeover' && request.method === 'POST') {
      const input = takeoverStartSchema.safeParse(await request.json().catch(() => null));
      if (!input.success) return new Response(null, { status: 400 });
      return Response.json(await startTakeover(agentId, input.data));
    }
    if (path === 'takeover' && request.method === 'DELETE') {
      await stopTakeover(agentId, true);
      return new Response(null, { status: 204 });
    }
    if (path === 'takeover/input' && request.method === 'POST') {
      const input = takeoverInputSchema.safeParse(await request.json().catch(() => null));
      if (!input.success) return new Response(null, { status: 400 });
      return Response.json(await takeoverInput(agentId, input.data.events));
    }
    return new Response(null, { status: 405 });
  } catch (error) {
    if (error instanceof BrowserSessionError)
      return Response.json({ error: error.message }, { status: 409 });
    throw error;
  }
}
