import { lookup } from 'node:dns/promises';
import { connect, createServer, isIP, type Socket } from 'node:net';

import { isPublicAddress } from '@/lib/runtime/research/urls';

const headerLimit = 8192;
const allowedPorts = new Set([80, 443]);

function refuse(client: Socket, status = '403 Forbidden') {
  client.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
}

/** The public address to connect to, resolved here so the browser never picks its own. */
async function publicAddress(host: string) {
  const bare = host.replace(/^\[|\]$/g, '');
  if (isIP(bare)) return isPublicAddress(bare) ? bare : null;
  if (!bare.includes('.') || /\.(localhost|local|internal|home\.arpa|invalid|test)\.?$/i.test(bare))
    return null;
  const addresses = await lookup(bare, { all: true }).catch(() => []);
  if (!addresses.length || !addresses.every(({ address }) => isPublicAddress(address))) return null;
  return addresses[0].address;
}

function tunnel(client: Socket, head: string, rest: Buffer) {
  const match = /^CONNECT ([^\s:]+|\[[^\]]+\]):(\d{1,5}) HTTP\/1\.[01]$/i.exec(
    head.split('\r\n')[0],
  );
  if (!match) return refuse(client, '405 Method Not Allowed');
  const port = Number(match[2]);
  if (!allowedPorts.has(port)) return refuse(client);
  void publicAddress(match[1]).then((address) => {
    if (!address || client.destroyed) return refuse(client);
    const upstream = connect({ host: address, port });
    let connected = false;
    upstream.setTimeout(30_000, () => upstream.destroy());
    upstream.once('connect', () => {
      connected = true;
      upstream.setTimeout(0);
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (rest.length) upstream.write(rest);
      client.pipe(upstream).pipe(client);
    });
    // 'close' always follows 'error', so the client is answered once, there.
    upstream.on('error', () => undefined);
    upstream.on('close', () => {
      if (connected) client.destroy();
      else if (!client.destroyed) refuse(client, '502 Bad Gateway');
    });
    client.on('error', () => upstream.destroy());
    client.on('close', () => upstream.destroy());
  });
}

let started: Promise<string> | undefined;

/**
 * A local CONNECT proxy for the agents' Chromium. Checking a URL before the browser resolves it
 * leaves room for DNS rebinding and misses WebSockets; here the checked address is the one used.
 */
export function egressProxy() {
  started ??= new Promise<string>((resolve, reject) => {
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
        tunnel(client, buffered.subarray(0, end).toString('latin1'), buffered.subarray(end + 4));
      };
      client.on('data', onData);
      client.on('error', () => client.destroy());
    });
    server.once('error', (error) => {
      started = undefined;
      reject(error);
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') return reject(new Error('No proxy port.'));
      server.unref();
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
  return started;
}
