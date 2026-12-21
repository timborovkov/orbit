import 'server-only';

import { env } from '@/lib/env';
import { browserLiveToken } from '@/lib/runtime/browser/live-token';

/** Call the worker's private live-view endpoint for one agent. Null when it is not configured. */
export async function workerBrowserLive(
  agentId: string,
  path: 'status' | 'frame' | 'takeover' | 'takeover/input',
  init: { method?: string; body?: unknown } = {},
) {
  const base = env().WORKER_INTERNAL_URL;
  if (!base) return null;
  return fetch(new URL(`/agents/${agentId}/${path}`, base), {
    method: init.method ?? 'GET',
    headers: {
      'x-orbit-live-token': browserLiveToken(agentId),
      ...(init.body !== undefined && { 'content-type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: 'no-store',
    signal: AbortSignal.timeout(path === 'takeover' ? 30_000 : 10_000),
  });
}
