import 'server-only';

import { env } from '@/lib/env';
import { browserLiveToken } from '@/lib/runtime/browser/live-token';

/** Call the worker's private live-view endpoint for one agent. Null when it is not configured. */
export async function workerBrowserLive(
  agentId: string,
  path: 'stream' | 'takeover' | 'takeover/input',
  init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
) {
  const base = env().WORKER_INTERNAL_URL;
  if (!base) return null;
  const method = init.method ?? 'GET';
  return fetch(new URL(`/agents/${agentId}/${path}`, base), {
    method,
    headers: {
      'x-orbit-live-token': browserLiveToken({ agentId, method, path }),
      ...(init.body !== undefined && { 'content-type': 'application/json' }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: 'no-store',
    signal: init.signal ?? AbortSignal.timeout(path === 'takeover' ? 30_000 : 10_000),
  });
}
