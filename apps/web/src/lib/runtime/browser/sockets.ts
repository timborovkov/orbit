import type { BrowserContext, Route } from 'playwright-core';

/** Marks the script of a worker, which a request does not otherwise tell from any other script. */
const WORKER_MARK = '__orbit_worker';

/**
 * What a worker's script starts with. Playwright routes only the sockets that pages open, and
 * leaves out some of what a worker started by another worker loads.
 */
const WORKER_PRELUDE =
  'delete self.WebSocket;delete self.WebSocketStream;delete self.Worker;delete self.SharedWorker;';

/**
 * Runs in every page and frame, before its own scripts. Shared workers go, because routing misses
 * their requests too; pages do without them in browsers that never had them. Other workers
 * start with the prelude, or not at all.
 */
function guardWorkers([mark, prelude]: [string, string]) {
  const scope = globalThis as unknown as Record<string, unknown>;
  delete scope.SharedWorker;
  const blobs = new Map<string, Blob>();
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (source) => {
    const url = create(source);
    if (source instanceof Blob) blobs.set(url, source);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    blobs.delete(String(url));
    revoke(url);
  };
  const script = (source: unknown, module: boolean) => {
    const url = new URL(String(source), document.baseURI);
    if (/^https?:$/.test(url.protocol)) {
      url.search += `${url.search ? '&' : '?'}${mark}`;
      return url.href;
    }
    const blob = blobs.get(url.href);
    if (!blob) throw new DOMException('This worker cannot start here.', 'SecurityError');
    // A module's imports run before its first line, so there the prelude is the first import.
    const start = module
      ? `import ${JSON.stringify(create(new Blob([prelude], { type: 'text/javascript' })))};`
      : prelude;
    return create(new Blob([start, blob], { type: blob.type || 'text/javascript' }));
  };
  type Trust = { createScriptURL: (url: string) => string };
  let trust: Trust | undefined;
  try {
    trust = (
      scope.trustedTypes as { createPolicy: (name: string, rules: Trust) => Trust } | undefined
    )?.createPolicy('orbit-worker', { createScriptURL: (url) => url });
  } catch {
    // The page allows only its own policies. If it also requires them, its workers do not start.
  }
  scope.Worker = new Proxy(Worker, {
    construct(target, [source, options]: [unknown, WorkerOptions?], self) {
      const url = script(source, options?.type === 'module');
      return Reflect.construct(
        target,
        [trust ? trust.createScriptURL(url) : url, options],
        self,
      ) as object;
    },
  });
}

const marked = new RegExp(`[?&]${WORKER_MARK}(?=#|$)`);

export function isWorkerScript(url: string) {
  return marked.test(url);
}

/** Load a worker's script without its sockets. */
export async function loadWorkerScript(route: Route) {
  try {
    const response = await route.fetch({
      url: route.request().url().replace(marked, ''),
      maxRedirects: 0,
      timeout: 15_000,
    });
    // Neither the browser nor Playwright brings a redirected request back to be guarded.
    if (response.status() >= 300 && response.status() < 400)
      throw new Error('The worker script moved.');
    const headers = response.headers();
    delete headers['content-encoding'];
    delete headers['content-length'];
    const policy = headers['content-security-policy'];
    // Also covers what a module imports, which runs before the script's first line.
    // Not 'self', which would allow the site's own sockets.
    const http = "connect-src http: https: blob: data:; worker-src 'none'";
    headers['content-security-policy'] = policy ? `${policy}, ${http}` : http;
    await route.fulfill({
      status: response.status(),
      headers,
      // Joined as bytes: the script may be in another charset.
      body: Buffer.concat([Buffer.from(WORKER_PRELUDE), await response.body()]),
    });
  } catch {
    await route.abort('blockedbyclient').catch(() => undefined);
  }
}

const phoenixEvents = new Set(['heartbeat', 'phx_join', 'phx_leave']);
const graphQLControls = new Set(['connection_init', 'connection_terminate', 'complete', 'stop']);

/**
 * Whether a message only opens or keeps a connection or asks for updates, in the formats of
 * common socket libraries. They send these by themselves, so counting them as changes would
 * use up the limit while the agent only reads. Anything else may be a change.
 */
export function isSocketUpkeep(message: string | Buffer) {
  if (typeof message !== 'string') return false;
  // Plain pings, Engine.IO's pings and upgrade, and joining or leaving a Socket.IO namespace.
  if (/^(?:|ping|pong|[23](?:probe)?|5|4[01](?:$|[/{][^]*))$/i.test(message)) return true;
  let parsed: unknown;
  try {
    // SignalR ends each message with a record separator.
    parsed = JSON.parse(message.endsWith('\u001e') ? message.slice(0, -1) : message);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object') return false;
  // Phoenix: [join, ref, topic, event, payload].
  if (Array.isArray(parsed)) return parsed.length === 5 && phoenixEvents.has(parsed[3] as string);
  const { type, op, event, action, command, identifier, topic, payload, protocol, version } =
    parsed as Record<string, unknown>;
  const names = Object.keys(parsed);
  if (
    names.length === 1 &&
    /^(?:ping|pong|heartbeat)$/i.test(String(type ?? op ?? event ?? action))
  )
    return true;
  // SignalR's ping and handshake.
  if (names.length === 1 && type === 6) return true;
  if (names.length === 2 && typeof protocol === 'string' && typeof version === 'number')
    return true;
  // Rails Action Cable.
  if ((command === 'subscribe' || command === 'unsubscribe') && typeof identifier === 'string')
    return true;
  if (typeof event === 'string')
    return (
      (typeof topic === 'string' && phoenixEvents.has(event)) ||
      /^pusher:(?:ping|pong|subscribe|unsubscribe)$/.test(event)
    );
  if (typeof type !== 'string') return false;
  if (graphQLControls.has(type)) return true;
  // GraphQL over WebSocket: a query or subscription reads, a mutation does not.
  const query = (payload as { query?: unknown } | null | undefined)?.query;
  if ((type !== 'subscribe' && type !== 'start') || typeof query !== 'string') return false;
  const text = query.replace(/#[^\n]*/g, ' ').trim();
  return /^(?:query\b|subscription\b|fragment\b|\{)/.test(text) && !/\bmutation\b/.test(text);
}

export interface SocketRules {
  /** Whether a page may open this socket at all. */
  mayOpen: (url: string) => boolean;
  /** Whether it may send one message now, which can be a change to the site. */
  maySend: (url: string) => Promise<boolean>;
}

/**
 * Hold WebSockets, and what workers send, to the session's write rules. Request routing misses
 * both, and a message can post just as a request can.
 */
export async function guardSockets(context: BrowserContext, rules: SocketRules) {
  await context.addInitScript(guardWorkers, [WORKER_MARK, WORKER_PRELUDE] as [string, string]);
  await context.routeWebSocket(/.*/, (socket) => {
    // The site's domains are matched on HTTPS addresses.
    const url = socket.url().replace(/^wss?:/, 'https:');
    // Closed rather than left silent, so that the page can fall back to requests.
    const refuse = () => socket.close({ code: 1008 }).catch(() => undefined);
    if (!rules.mayOpen(url)) return void refuse();
    const server = socket.connectToServer();
    let refused = false;
    let queue = Promise.resolve();
    socket.onMessage((message) => {
      // One at a time, so that messages arrive in the order the page sent them.
      queue = queue.then(async () => {
        if (refused) return;
        if (
          isSocketUpkeep(message) ? rules.mayOpen(url) : await rules.maySend(url).catch(() => false)
        )
          return server.send(message);
        refused = true;
        await Promise.all([refuse(), server.close().catch(() => undefined)]);
      });
    });
    // A page may close right after it sends; what it sent is still being checked then.
    socket.onClose((code, reason) => {
      queue = queue.then(() => server.close({ code, reason }).catch(() => undefined));
    });
  });
}
