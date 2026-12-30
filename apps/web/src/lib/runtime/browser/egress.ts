import { lookup } from 'node:dns/promises';
import { connect, createServer, isIP, type Socket } from 'node:net';

import { isPublicAddress } from '@/lib/runtime/research/urls';

const headerLimit = 8192;
const allowedPorts = new Set([80, 443]);

function refuse(client: Socket, status = '403 Forbidden') {
  client.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
}

/** Where the proxy may connect for a host and port; null refuses the host. */
export type EgressResolver = (
  host: string,
  port: number,
) => Promise<{ host: string; port: number }[] | null>;

/** Public addresses only, resolved here so the browser never picks its own. */
async function publicAddresses(host: string, port: number) {
  const bare = host.replace(/^\[|\]$/g, '');
  if (isIP(bare)) return isPublicAddress(bare) ? [{ host: bare, port }] : null;
  if (!bare.includes('.') || /\.(localhost|local|internal|home\.arpa|invalid|test)\.?$/i.test(bare))
    return null;
  const addresses = await lookup(bare, { all: true }).catch(() => []);
  if (!addresses.length || !addresses.every(({ address }) => isPublicAddress(address))) return null;
  return addresses.map(({ address }) => ({ host: address, port }));
}

/** Connect to the first target that answers; later ones cover an unreachable address family. */
async function connectFirst(targets: { host: string; port: number }[]) {
  for (const target of targets) {
    const socket = await new Promise<Socket | null>((resolve) => {
      const upstream = connect(target);
      upstream.setTimeout(10_000, () => upstream.destroy());
      upstream.once('connect', () => {
        upstream.setTimeout(0);
        upstream.off('error', fail).off('close', fail);
        resolve(upstream);
      });
      const fail = () => {
        upstream.destroy();
        resolve(null);
      };
      upstream.once('error', fail);
      upstream.once('close', fail);
    });
    if (socket) return socket;
  }
  return null;
}

function join(client: Socket, upstream: Socket) {
  upstream.on('error', () => client.destroy());
  upstream.on('close', () => client.destroy());
  client.on('error', () => upstream.destroy());
  client.on('close', () => upstream.destroy());
}

const hopHeaders = /^(?:connection|keep-alive|proxy-connection|proxy-authorization|host|upgrade):/i;

/**
 * Chromium sends http:// pages to a proxy in absolute form rather than through CONNECT. Only
 * reads go out over plain HTTP, one request per connection, with the host checked like CONNECT.
 */
async function forward(client: Socket, lines: string[], resolve: EgressResolver) {
  const match = /^(GET|HEAD) (\S+) HTTP\/1\.[01]$/.exec(lines[0]);
  const url = match ? URL.parse(match[2]) : null;
  if (!match || !url || url.protocol !== 'http:' || url.username || url.password)
    return refuse(client, '405 Method Not Allowed');
  const port = Number(url.port || 80);
  if (port !== 80) return refuse(client);
  const targets = await resolve(url.hostname, port);
  if (!targets?.length || client.destroyed) return refuse(client);
  const upstream = await connectFirst(targets);
  if (!upstream) return refuse(client, '502 Bad Gateway');
  if (client.destroyed) return upstream.destroy();
  join(client, upstream);
  upstream.write(
    [
      `${match[1]} ${url.pathname}${url.search} HTTP/1.1`,
      `Host: ${url.host}`,
      ...lines.slice(1).filter((line) => line && !hopHeaders.test(line)),
      'Connection: close',
      '',
      '',
    ].join('\r\n'),
  );
  // Anything else Chromium sends on this connection is not forwarded: the next request may be
  // for another host.
  upstream.pipe(client);
}

function tunnel(client: Socket, head: string, rest: Buffer, resolve: EgressResolver) {
  const lines = head.split('\r\n');
  const match = /^CONNECT ([^\s:]+|\[[^\]]+\]):(\d{1,5}) HTTP\/1\.[01]$/i.exec(lines[0]);
  if (!match) {
    void forward(client, lines, resolve).catch(() => client.destroy());
    return;
  }
  const port = Number(match[2]);
  if (!allowedPorts.has(port)) return refuse(client);
  void (async () => {
    const targets = await resolve(match[1], port);
    if (!targets?.length || client.destroyed) return refuse(client);
    const upstream = await connectFirst(targets);
    if (!upstream) return refuse(client, '502 Bad Gateway');
    if (client.destroyed) return upstream.destroy();
    join(client, upstream);
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (rest.length) upstream.write(rest);
    client.pipe(upstream).pipe(client);
  })().catch(() => client.destroy());
}

/** Start a proxy on a random loopback port. Tests pass their own resolver. */
export function startEgressProxy(resolve: EgressResolver) {
  return new Promise<{ url: string; close: () => void }>((done, reject) => {
    const server = createServer((client) => {
      let buffered = Buffer.alloc(0);
      client.setTimeout(10_000, () => client.destroy());
      const onData = (chunk: Buffer) => {
        buffered = Buffer.concat([buffered, chunk]);
        const end = buffered.indexOf('\r\n\r\n');
        if (end === -1) {
          if (buffered.length > headerLimit) refuse(client, '431 Request Header Fields Too Large');
          return;
        }
        client.off('data', onData);
        client.setTimeout(0);
        tunnel(
          client,
          buffered.subarray(0, end).toString('latin1'),
          buffered.subarray(end + 4),
          resolve,
        );
      };
      client.on('data', onData);
      client.on('error', () => client.destroy());
    });
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') return reject(new Error('No proxy port.'));
      server.unref();
      done({ url: `http://127.0.0.1:${address.port}`, close: () => server.close() });
    });
  });
}

let started: Promise<string> | undefined;

/**
 * The agents' Chromium sends every connection through this local proxy. Checking a URL before
 * the browser resolves it leaves room for DNS rebinding and misses WebSockets; here the checked
 * address is the one used.
 */
export function egressProxy() {
  started ??= startEgressProxy(publicAddresses).then(
    ({ url }) => url,
    (error: unknown) => {
      started = undefined;
      throw error;
    },
  );
  return started;
}
