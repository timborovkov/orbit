import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { type AddressInfo, connect, createServer, type Server } from 'node:net';

import { egressProxy, type EgressResolver, startEgressProxy } from '@/lib/runtime/browser/egress';

// Real sockets end to end: the proxy, a TCP echo server and an HTTP server on loopback. The
// resolver stands in for DNS so fixture hosts can point at them.
let echo: Server;
let web: HttpServer;
let echoPort = 0;
let webPort = 0;
const seen: string[] = [];

beforeAll(async () => {
  echo = createServer((socket) => socket.pipe(socket));
  await new Promise<void>((done) => echo.listen(0, '127.0.0.1', done));
  echoPort = (echo.address() as AddressInfo).port;
  web = createHttpServer((request, response) => {
    seen.push(`${request.method} ${request.url} host=${request.headers.host}`);
    response.end('fixture page');
  });
  await new Promise<void>((done) => web.listen(0, '127.0.0.1', done));
  webPort = (web.address() as AddressInfo).port;
});

afterAll(() => {
  echo.close();
  web.close();
});

/** Send raw bytes to the proxy and collect everything it answers until it closes. */
function exchange(proxyUrl: string, request: string, then?: string) {
  const { port, hostname } = new URL(proxyUrl);
  return new Promise<string>((resolve, reject) => {
    const socket = connect(Number(port), hostname, () => socket.write(request));
    let reply = '';
    socket.on('data', (chunk) => {
      reply += chunk.toString('latin1');
      if (then && reply.includes('200 Connection Established') && !reply.includes(then)) {
        socket.write(then);
      } else if (then && reply.includes(then)) socket.end();
    });
    socket.on('close', () => resolve(reply));
    socket.on('error', reject);
    setTimeout(() => socket.destroy(), 5000);
  });
}

async function proxyWith(resolve: EgressResolver) {
  const proxy = await startEgressProxy(resolve);
  return proxy;
}

test('production proxy refuses local targets, other ports and malformed requests', async () => {
  const proxy = await egressProxy();
  expect(await exchange(proxy, 'CONNECT 127.0.0.1:443 HTTP/1.1\r\n\r\n')).toMatch(
    /^HTTP\/1\.1 403/,
  );
  expect(await exchange(proxy, 'CONNECT [::1]:443 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 403/);
  expect(await exchange(proxy, 'CONNECT 10.0.0.8:443 HTTP/1.1\r\n\r\n')).toMatch(/^HTTP\/1\.1 403/);
  expect(await exchange(proxy, 'CONNECT orbit.internal:443 HTTP/1.1\r\n\r\n')).toMatch(
    /^HTTP\/1\.1 403/,
  );
  expect(await exchange(proxy, 'CONNECT example.com:22 HTTP/1.1\r\n\r\n')).toMatch(
    /^HTTP\/1\.1 403/,
  );
  expect(await exchange(proxy, 'DELETE http://example.com/ HTTP/1.1\r\n\r\n')).toMatch(
    /^HTTP\/1\.1 405/,
  );
  expect(await exchange(proxy, 'x'.repeat(9000))).toMatch(/^HTTP\/1\.1 431/);
});

test('a CONNECT tunnel carries bytes both ways to the resolved address', async () => {
  const proxy = await proxyWith((host, port) =>
    Promise.resolve(
      host === 'site.example' && port === 443 ? [{ host: '127.0.0.1', port: echoPort }] : null,
    ),
  );
  try {
    const reply = await exchange(
      proxy.url,
      'CONNECT site.example:443 HTTP/1.1\r\n\r\n',
      'ping through the tunnel',
    );
    expect(reply).toStartWith('HTTP/1.1 200 Connection Established\r\n\r\n');
    expect(reply).toContain('ping through the tunnel');
    expect(await exchange(proxy.url, 'CONNECT other.example:443 HTTP/1.1\r\n\r\n')).toMatch(
      /^HTTP\/1\.1 403/,
    );
  } finally {
    proxy.close();
  }
});

test('plain HTTP pages are forwarded to the resolved address', async () => {
  const proxy = await proxyWith((host, port) =>
    Promise.resolve(
      host === 'blog.example' && port === 80 ? [{ host: '127.0.0.1', port: webPort }] : null,
    ),
  );
  try {
    seen.length = 0;
    // The form Chromium uses for http:// URLs through an HTTP proxy.
    const reply = await exchange(
      proxy.url,
      'GET http://blog.example/article?id=7 HTTP/1.1\r\nHost: blog.example\r\nProxy-Connection: keep-alive\r\n\r\n',
    );
    expect(reply).toMatch(/^HTTP\/1\.1 200/);
    expect(reply).toContain('fixture page');
    expect(seen).toEqual(['GET /article?id=7 host=blog.example']);
    expect(
      await exchange(proxy.url, 'GET http://blog.example:8080/ HTTP/1.1\r\nHost: x\r\n\r\n'),
    ).toMatch(/^HTTP\/1\.1 403/);
  } finally {
    proxy.close();
  }
});

test('an unreachable first address falls back to the next one', async () => {
  // The echo server listens on IPv4 only, so ::1 refuses the connection.
  const proxy = await proxyWith(() =>
    Promise.resolve([
      { host: '::1', port: echoPort },
      { host: '127.0.0.1', port: echoPort },
    ]),
  );
  try {
    const reply = await exchange(proxy.url, 'CONNECT dual.example:443 HTTP/1.1\r\n\r\n', 'hello');
    expect(reply).toStartWith('HTTP/1.1 200 Connection Established');
    expect(reply).toContain('hello');
  } finally {
    proxy.close();
  }
});

test('when every address fails the browser gets 502', async () => {
  const closed = createServer();
  await new Promise<void>((done) => closed.listen(0, '127.0.0.1', done));
  const port = (closed.address() as AddressInfo).port;
  closed.close();
  const proxy = await proxyWith(() => Promise.resolve([{ host: '127.0.0.1', port }]));
  try {
    expect(await exchange(proxy.url, 'CONNECT gone.example:443 HTTP/1.1\r\n\r\n')).toMatch(
      /^HTTP\/1\.1 502/,
    );
  } finally {
    proxy.close();
  }
});
