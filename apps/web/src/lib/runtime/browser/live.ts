import type { z } from 'zod';

import { OPEN_WEB } from '@/lib/browser/sites';
import {
  type TakeoverInput,
  takeoverInputSchema,
  takeoverStartSchema,
} from '@/lib/browser/takeover';
import { verifyBrowserLiveToken } from '@/lib/runtime/browser/live-token';
import {
  BrowserSession,
  BrowserSessionError,
  latestFrame,
  openSession,
} from '@/lib/runtime/browser/session';
import {
  loadBrowserAccount,
  resolveBrowserSite,
  setBrowserAccountStatus,
} from '@/lib/runtime/browser/store';

const takeoverIdleMs = 10 * 60_000;
const takeovers = new Map<
  string,
  {
    session: BrowserSession;
    idle: ReturnType<typeof setTimeout>;
    refresh: ReturnType<typeof setInterval>;
  }
>();

function touch(agentId: string) {
  const entry = takeovers.get(agentId);
  if (!entry) return;
  clearTimeout(entry.idle);
  entry.idle = setTimeout(() => void stopTakeover(agentId), takeoverIdleMs);
}

function browserLiveStatus(agentId: string) {
  const session = openSession(agentId);
  const frame = latestFrame(agentId);
  return {
    session: session ? { purpose: session.purpose, site: session.site.key } : null,
    frameAt: frame?.at ?? null,
  };
}

/** Open a takeover session from the saved profile. Waits briefly for agent work to finish. */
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
  const home = site.home;
  const session = await BrowserSession.open({
    agentId,
    site,
    purpose: 'takeover',
    holder: `admin:${input.admin}`,
    signal: new AbortController().signal,
    waitMs: 15_000,
  });
  const refresh = setInterval(() => void session.refreshFrame(), 1500);
  takeovers.set(agentId, { session, refresh, idle: setTimeout(() => undefined, 0) });
  touch(agentId);
  try {
    await session.goto(home);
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
  clearInterval(entry.refresh);
}

async function takeoverInput(agentId: string, input: TakeoverInput) {
  const entry = takeovers.get(agentId);
  if (!entry || entry.session.isClosed) throw new BrowserSessionError('No takeover is open.');
  touch(agentId);
  await entry.session.takeoverInput(input);
}

/** Hand back: save the profile and let the agent continue on its own. */
async function stopTakeover(agentId: string) {
  const entry = takeovers.get(agentId);
  if (!entry) return;
  forget(agentId);
  const { session } = entry;
  await session.record('takeover handed back').catch(() => undefined);
  await session.close(true);
  const account = await loadBrowserAccount(agentId, session.site.key);
  if (account)
    await setBrowserAccountStatus(account.id, 'unknown', 'Handed back by an administrator.');
}

export async function stopAllTakeovers() {
  await Promise.all([...takeovers.keys()].map((agentId) => stopTakeover(agentId)));
}

const route = /^\/agents\/([0-9a-f-]{36})\/(status|frame|takeover|takeover\/input)$/;

/** The worker's private live-view endpoint. Every request needs a token for its agent. */
export async function handleBrowserLiveRequest(request: Request) {
  const match = route.exec(new URL(request.url).pathname);
  if (!match) return new Response(null, { status: 404 });
  const [, agentId, path] = match;
  const target = { agentId, method: request.method, path };
  if (!verifyBrowserLiveToken(target, request.headers.get('x-orbit-live-token')))
    return new Response(null, { status: 401 });
  try {
    if (path === 'status' && request.method === 'GET')
      return Response.json(browserLiveStatus(agentId));
    if (path === 'frame' && request.method === 'GET') {
      const frame = latestFrame(agentId);
      if (!frame) return new Response(null, { status: 204 });
      return new Response(new Uint8Array(frame.jpeg), {
        headers: { 'content-type': 'image/jpeg', 'cache-control': 'no-store' },
      });
    }
    if (path === 'takeover' && request.method === 'POST') {
      const input = takeoverStartSchema.safeParse(await request.json().catch(() => null));
      if (!input.success) return new Response(null, { status: 400 });
      return Response.json(await startTakeover(agentId, input.data));
    }
    if (path === 'takeover' && request.method === 'DELETE') {
      await stopTakeover(agentId);
      return new Response(null, { status: 204 });
    }
    if (path === 'takeover/input' && request.method === 'POST') {
      const input = takeoverInputSchema.safeParse(await request.json().catch(() => null));
      if (!input.success) return new Response(null, { status: 400 });
      await takeoverInput(agentId, input.data);
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 405 });
  } catch (error) {
    if (error instanceof BrowserSessionError)
      return Response.json({ error: error.message }, { status: 409 });
    throw error;
  }
}
