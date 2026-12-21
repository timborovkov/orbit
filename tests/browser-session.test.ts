import { afterAll, beforeAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import postgres from 'postgres';

import { planBrowserSubmit } from '@/lib/browser/submit';
import { startEgressProxy } from '@/lib/runtime/browser/egress';
import {
  BrowserBusyError,
  BrowserSession,
  BrowserSessionError,
  useTestBrowserNetwork,
} from '@/lib/runtime/browser/session';
import { loadBrowserProfile } from '@/lib/runtime/browser/store';
import { removeBrowserAccount } from '@/lib/server/browser-mutations';

// Real Chromium, the real session guards and real PostgreSQL. X and Reddit are local HTTPS
// fixtures reached through a test egress proxy; `received` is what actually got to the "site".
const databaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgres://orbit:orbit_dev@127.0.0.1:5432/orbit_test';
if (!new URL(databaseUrl).pathname.endsWith('/orbit_test')) throw new Error('Use orbit_test.');
process.env.DATABASE_URL = databaseUrl;
process.env.ORBIT_ENCRYPTION_KEY ??= 'a'.repeat(64);
const sql = postgres(databaseUrl);
const actor = 'browser-session-fixture@example.test';
const agents: string[] = [];
const received: { method: string; host: string; path: string; body: string }[] = [];
let certDir = '';
let fixture: ReturnType<typeof Bun.serve> | undefined;
let proxy: { url: string; close: () => void } | undefined;

const statusPage = (id: string) => `<!doctype html><title>Post ${id}</title>
<article data-testid="tweet"><p data-testid="tweetText">Post ${id}</p></article>
<textarea aria-label="Post your reply"></textarea>
<button data-testid="tweetButton" onclick="reply()">Reply</button>
<button data-testid="like" onclick="like()">Like</button>
<button data-testid="retweet" onclick="call('CreateRetweet', { tweet_id: '${id}' })">Repost</button>
<script>
const call = (op, variables) => fetch('/i/api/graphql/q1/' + op, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ variables }) });
function reply() {
  call('CreateTweet', { tweet_text: document.querySelector('textarea').value,
    reply: { in_reply_to_tweet_id: '${id}' } });
}
function like() { call('FavoriteTweet', { tweet_id: '${id}' }); }
</script>`;

/** A profile loads its account id the way X does, and offers Follow and a message box. */
const profilePage = (handle: string, id: string) => `<!doctype html><title>@${handle}</title>
<h1>@${handle}</h1>
<button data-testid="${id}-follow" onclick="fetch('/i/api/1.1/friendships/create.json',
{method:'POST',body:'user_id=${id}'})">Follow</button>
${dmComposer(id)}
<script>fetch('/i/api/graphql/u1/UserByScreenName?variables=' +
  encodeURIComponent(JSON.stringify({ screen_name: '${handle}' })));</script>`;

const dmComposer = (recipient: string) => `<textarea aria-label="Start a new message"></textarea>
<button data-testid="dmComposerSendButton" onclick="fetch('/i/api/1.1/dm/new2.json', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ conversation_id: '7-${recipient}',
    text: document.querySelector('textarea').value }) })">Send</button>`;

const pages: Record<string, Record<string, string>> = {
  'x.com': {
    '/alice': profilePage('alice', '11'),
    '/bob': profilePage('bob', '22'),
    // The inbox lists @alice, but its open conversation is with bob.
    '/messages': `<!doctype html><title>Messages</title>
<ul><li>@alice · Thanks for the intro</li><li>@bob · See you there</li></ul>${dmComposer('22')}`,
    '/i/flow/login': `<!doctype html><title>Log in</title>
<input type="search" aria-label="Search query">
<input type="text" aria-label="Phone, email, or username" autocomplete="username">
<input type="password" aria-label="Password" autocomplete="current-password">`,
    '/home': '<!doctype html><title>Home</title><a href="/compose/post">Post</a>',
    '/alice/status/100': statusPage('100'),
    '/bob/status/200': statusPage('200'),
    '/settings/profile': `<!doctype html><title>Profile</title>
<input aria-label="Bio"><button onclick="fetch('/i/api/1.1/account/update_profile.json',
{method:'POST',body:'description=hijacked'})">Save</button>`,
  },
  'www.reddit.com': {
    '/r/test/comments/abc123/title/': `<!doctype html><title>Reddit post</title>
<shreddit-post id="t3_abc123" permalink="/r/test/comments/abc123/title/" author="carol"
  post-title="A post"></shreddit-post>
<script>
customElements.define('shreddit-post', class extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = '<button aria-label="Upvote">Upvote</button>' +
      '<button aria-label="Downvote">Downvote</button>';
    root.querySelectorAll('button').forEach((button, index) => {
      button.onclick = () => fetch('/svc/shreddit/vote', {
        method: 'POST', body: new URLSearchParams({ id: this.id, dir: index ? '-1' : '1' }) });
    });
  }
});
</script>`,
  },
};

beforeAll(async () => {
  certDir = mkdtempSync(join(tmpdir(), 'orbit-browser-fixture-'));
  const openssl = Bun.spawnSync([
    'openssl',
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=x.com',
    '-addext',
    'subjectAltName=DNS:x.com,DNS:*.x.com,DNS:reddit.com,DNS:*.reddit.com',
    '-keyout',
    join(certDir, 'key.pem'),
    '-out',
    join(certDir, 'cert.pem'),
  ]);
  if (openssl.exitCode !== 0) throw new Error(openssl.stderr.toString());
  fixture = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    tls: {
      cert: readFileSync(join(certDir, 'cert.pem'), 'utf8'),
      key: readFileSync(join(certDir, 'key.pem'), 'utf8'),
    },
    async fetch(request) {
      const url = new URL(request.url);
      const host = (request.headers.get('host') ?? '').replace(/:\d+$/, '');
      received.push({
        method: request.method,
        host,
        path: url.pathname,
        body: request.method === 'GET' ? '' : await request.text(),
      });
      const page = pages[host]?.[url.pathname];
      if (page) return new Response(page, { headers: { 'content-type': 'text/html' } });
      if (url.pathname.endsWith('/UserByScreenName')) {
        const { screen_name } = JSON.parse(url.searchParams.get('variables') ?? '{}');
        const ids: Record<string, string> = { alice: '11', bob: '22' };
        return Response.json({ data: { user: { result: { rest_id: ids[screen_name] } } } });
      }
      if (url.pathname.includes('CreateTweet'))
        return Response.json({
          data: { create_tweet: { tweet_results: { result: { rest_id: '999' } } } },
        });
      return Response.json({ ok: true });
    },
  });
  const port = fixture.port!;
  proxy = await startEgressProxy((host, requested) =>
    Promise.resolve(
      requested === 443 && (host === 'x.com' || host.endsWith('reddit.com'))
        ? [{ host: '127.0.0.1', port }]
        : null,
    ),
  );
  await useTestBrowserNetwork({ proxy: proxy.url });
});

afterAll(async () => {
  await useTestBrowserNetwork(undefined);
  proxy?.close();
  await fixture?.stop(true);
  rmSync(certDir, { recursive: true, force: true });
  for (const id of agents) {
    await sql`delete from browser_steps where agent_id = ${id}`;
    await sql`delete from browser_leases where agent_id = ${id}`;
    await sql`delete from browser_profiles where agent_id = ${id}`;
    await sql`delete from browser_accounts where agent_id = ${id}`;
    await sql`delete from agents where id = ${id}`;
  }
  await sql`delete from audit where actor = ${actor}`;
  await sql.end();
});

async function agent() {
  const id = randomUUID();
  agents.push(id);
  await sql`insert into agents (id, name, mission) values (${id}, ${'Browser fixture ' + id}, 'Test the browser.')`;
  return id;
}

async function account(agentId: string, site: 'x' | 'reddit') {
  await sql`insert into browser_accounts (agent_id, site, username, handle, encrypted_password)
    values (${agentId}, ${site}, ${'fixture-' + site}, ${'fixture_' + site}, 'unused')`;
}

function open(
  agentId: string,
  site: 'x' | 'reddit',
  purpose: 'task' | 'submit',
  submission?: Parameters<typeof BrowserSession.open>[0]['submission'],
) {
  return BrowserSession.open({
    agentId,
    site,
    purpose,
    holder: `test:${randomUUID()}`,
    signal: new AbortController().signal,
    waitMs: 2000,
    submission,
  });
}

function plan(input: Parameters<typeof planBrowserSubmit>[0]) {
  const parsed = planBrowserSubmit(input);
  if (!('plan' in parsed)) throw new Error(parsed.error);
  return parsed.plan;
}

const writes = (path: string) =>
  received.filter((request) => request.method !== 'GET' && request.path.includes(path));

/** A request the page itself sends, as a site script would. */
async function pagePost(session: BrowserSession, url: string, body = '{}') {
  return session.page.evaluate(
    async ([target, payload]) => {
      try {
        await fetch(target, { method: 'POST', body: payload, mode: 'no-cors' });
        return 'sent';
      } catch {
        return 'blocked';
      }
    },
    [url, body] as const,
  );
}

test('browsing reads the site but never publishes', async () => {
  const agentId = await agent();
  const session = await open(agentId, 'x', 'task');
  try {
    received.length = 0;
    await session.goto('https://x.com/alice/status/100');
    const page = await session.observe();
    expect(page.posts.map(({ id }) => id)).toEqual([]);
    const reply = page.elements.find(({ testId }) => testId === 'tweetButton')!;
    expect(reply.label).toBe('Reply');
    await expect(session.click(reply.ref)).rejects.toBeInstanceOf(BrowserSessionError);
    // A page script that tries anyway is stopped before the request leaves the browser.
    expect(await pagePost(session, '/i/api/graphql/q1/CreateTweet')).toBe('blocked');
    expect(await pagePost(session, '/i/api/graphql/q1/FavoriteTweet')).toBe('blocked');
    expect(
      await session.page.evaluate(() =>
        fetch('/i/api/graphql/q2/HomeTimeline').then((response) => response.status),
      ),
    ).toBe(200);
    expect(writes('CreateTweet')).toEqual([]);
    expect(writes('FavoriteTweet')).toEqual([]);
    expect(received.some(({ path }) => path.endsWith('/HomeTimeline'))).toBe(true);
  } finally {
    await session.close(false);
  }
}, 60_000);

test('browsing cannot change the agent’s own account', async () => {
  const agentId = await agent();
  const session = await open(agentId, 'x', 'task');
  try {
    received.length = 0;
    await session.goto('https://x.com/settings/profile');
    expect(await pagePost(session, '/i/api/1.1/account/update_profile.json', 'description=x')).toBe(
      'blocked',
    );
    expect(await pagePost(session, '/i/api/1.1/account/settings.json', 'protected=true')).toBe(
      'blocked',
    );
    expect(await pagePost(session, '/i/api/graphql/q3/UpdateProfile')).toBe('blocked');
    const save = (await session.observe()).elements.find(({ label }) => label === 'Save')!;
    await expect(session.click(save.ref)).rejects.toBeInstanceOf(BrowserSessionError);
    expect(received.filter(({ method }) => method !== 'GET')).toEqual([]);
  } finally {
    await session.close(false);
  }
}, 60_000);

test('a session on one site cannot write to or open another site', async () => {
  const agentId = await agent();
  const session = await open(agentId, 'x', 'task');
  try {
    received.length = 0;
    await session.goto('https://x.com/home');
    expect(await pagePost(session, 'https://www.reddit.com/svc/shreddit/vote', 'id=t3_1')).toBe(
      'blocked',
    );
    await expect(
      session.page.goto('https://www.reddit.com/r/test/comments/abc123/title/'),
    ).rejects.toThrow();
    expect(received.filter(({ host }) => host.endsWith('reddit.com'))).toEqual([]);
  } finally {
    await session.close(false);
  }
}, 60_000);

test('an approved reply is published once, on the approved post only', async () => {
  const agentId = await agent();
  const approved = plan({
    site: 'x',
    kind: 'reply',
    target: 'https://x.com/alice/status/100',
    text: 'Approved reply',
  });
  const session = await open(agentId, 'x', 'submit', approved);
  try {
    received.length = 0;
    await session.goto('https://x.com/alice/status/100');
    let page = await session.observe();
    const box = page.elements.find(({ label }) => label === 'Post your reply')!;
    await session.typeApproved(box.ref, 'Approved reply');
    page = await session.observe();
    const reply = page.elements.find(({ testId }) => testId === 'tweetButton')!;
    // The browser model may not click it; Orbit does, once, after its final checks.
    await expect(session.click(reply.ref)).rejects.toBeInstanceOf(BrowserSessionError);
    const published = await session.publish(reply.ref);
    expect(published).toMatchObject({ sent: true, ok: true, status: 200 });
    expect(await session.publish(reply.ref)).toMatchObject({ sent: false });
    expect(await pagePost(session, '/i/api/graphql/q1/CreateTweet')).toBe('blocked');
    const sent = writes('CreateTweet');
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].body)).toEqual({
      variables: { tweet_text: 'Approved reply', reply: { in_reply_to_tweet_id: '100' } },
    });
  } finally {
    await session.close(false);
  }
}, 60_000);

test('an approved reply is not published under a different post', async () => {
  const agentId = await agent();
  const approved = plan({
    site: 'x',
    kind: 'reply',
    target: 'https://x.com/alice/status/100',
    text: 'Approved reply',
  });
  const session = await open(agentId, 'x', 'submit', approved);
  try {
    received.length = 0;
    // The browser model wandered to another post, by mistake or because a page told it to.
    await session.goto('https://x.com/bob/status/200');
    let page = await session.observe();
    const box = page.elements.find(({ label }) => label === 'Post your reply')!;
    await session.typeApproved(box.ref, 'Approved reply');
    page = await session.observe();
    const reply = page.elements.find(({ testId }) => testId === 'tweetButton')!;
    expect(await session.publish(reply.ref)).toMatchObject({ sent: false });
    expect(writes('CreateTweet')).toEqual([]);
  } finally {
    await session.close(false);
  }
}, 60_000);

test('controls inside shadow DOM are observed and an approved upvote reaches the site', async () => {
  const agentId = await agent();
  const approved = plan({
    site: 'reddit',
    kind: 'like',
    target: 'https://www.reddit.com/r/test/comments/abc123/title/',
  });
  const session = await open(agentId, 'reddit', 'submit', approved);
  try {
    received.length = 0;
    await session.goto(approved.url);
    const page = await session.observe();
    const upvote = page.elements.find(({ label }) => label === 'Upvote');
    expect(upvote).toBeDefined();
    expect(page.posts).toMatchObject([{ id: 't3_abc123', authorHandle: 'carol' }]);
    expect(await session.publish(upvote!.ref)).toMatchObject({ sent: true, ok: true });
    expect(writes('/svc/shreddit/vote').map(({ body }) => body)).toEqual(['id=t3_abc123&dir=1']);
  } finally {
    await session.close(false);
  }
}, 60_000);

test('one agent has one browser session at a time', async () => {
  const agentId = await agent();
  const first = await open(agentId, 'x', 'task');
  try {
    await expect(open(agentId, 'x', 'task')).rejects.toBeInstanceOf(BrowserBusyError);
  } finally {
    await first.close(false);
  }
  const second = await open(agentId, 'x', 'task');
  await second.close(false);
}, 60_000);

const cookie = (name: string, domain: string) => ({
  name,
  value: 'fixture',
  domain,
  path: '/',
  secure: true,
  sameSite: 'Lax' as const,
  expires: Math.floor(Date.now() / 1000) + 3600,
});

test('removing one site’s account signs the agent out of that site only', async () => {
  const agentId = await agent();
  await account(agentId, 'x');
  await account(agentId, 'reddit');
  const session = await open(agentId, 'x', 'task');
  await session.page
    .context()
    .addCookies([cookie('auth_token', '.x.com'), cookie('reddit_session', '.reddit.com')]);
  await session.close(true);
  expect((await loadBrowserProfile(agentId))?.cookies?.map(({ name }) => name).sort()).toEqual([
    'auth_token',
    'reddit_session',
  ]);
  expect(await removeBrowserAccount(actor, agentId, 'x')).toMatchObject({
    message: expect.any(String),
  });
  expect((await loadBrowserProfile(agentId))?.cookies?.map(({ name }) => name)).toEqual([
    'reddit_session',
  ]);
}, 60_000);

test('removing an account while its session is open still signs the agent out', async () => {
  const agentId = await agent();
  await account(agentId, 'x');
  await account(agentId, 'reddit');
  const session = await open(agentId, 'x', 'task');
  await session.page
    .context()
    .addCookies([cookie('auth_token', '.x.com'), cookie('reddit_session', '.reddit.com')]);
  await session.saveProfile();
  await removeBrowserAccount(actor, agentId, 'x');
  // The task finishes after the removal and saves what its browser still holds.
  await session.close(true);
  expect((await loadBrowserProfile(agentId))?.cookies?.map(({ name }) => name)).toEqual([
    'reddit_session',
  ]);
}, 60_000);

test('an approved like cannot be published as a repost, a reply or a downvote', async () => {
  const agentId = await agent();
  const like = plan({ site: 'x', kind: 'like', target: 'https://x.com/alice/status/100' });
  const session = await open(agentId, 'x', 'submit', like);
  try {
    received.length = 0;
    await session.goto(like.url);
    const page = await session.observe();
    const repost = page.elements.find(({ testId }) => testId === 'retweet')!;
    const reply = page.elements.find(({ testId }) => testId === 'tweetButton')!;
    expect(await session.publish(repost.ref)).toMatchObject({ sent: false });
    expect(await session.publish(reply.ref)).toMatchObject({ sent: false });
    expect(writes('CreateRetweet')).toEqual([]);
    expect(writes('CreateTweet')).toEqual([]);
  } finally {
    await session.close(false);
  }
  const upvote = plan({
    site: 'reddit',
    kind: 'like',
    target: 'https://www.reddit.com/r/test/comments/abc123/title/',
  });
  const reddit = await open(agentId, 'reddit', 'submit', upvote);
  try {
    received.length = 0;
    await reddit.goto(upvote.url);
    const downvote = (await reddit.observe()).elements.find(({ label }) => label === 'Downvote')!;
    expect(await reddit.publish(downvote.ref)).toMatchObject({ sent: false });
    expect(writes('/svc/shreddit/vote')).toEqual([]);
  } finally {
    await reddit.close(false);
  }
}, 90_000);

test('an approved message goes only to the approved person', async () => {
  const agentId = await agent();
  const message = plan({ site: 'x', kind: 'dm', target: 'alice', text: 'Hello Alice' });
  const session = await open(agentId, 'x', 'submit', message);
  try {
    received.length = 0;
    await session.goto(message.url);
    // The inbox names @alice, but its open conversation is someone else's.
    await session.goto('https://x.com/messages');
    let page = await session.observe();
    let box = page.elements.find(({ label }) => label === 'Start a new message')!;
    await session.typeApproved(box.ref, 'Hello Alice');
    page = await session.observe();
    let send = page.elements.find(({ testId }) => testId === 'dmComposerSendButton')!;
    expect(await session.publish(send.ref)).toMatchObject({ sent: false });
    expect(writes('dm/new2')).toEqual([]);
    await session.goto(message.url);
    page = await session.observe();
    box = page.elements.find(({ label }) => label === 'Start a new message')!;
    await session.typeApproved(box.ref, 'Hello Alice');
    page = await session.observe();
    send = page.elements.find(({ testId }) => testId === 'dmComposerSendButton')!;
    expect(await session.publish(send.ref)).toMatchObject({ sent: true, ok: true });
    expect(writes('dm/new2').map(({ body }) => JSON.parse(body))).toEqual([
      { conversation_id: '7-11', text: 'Hello Alice' },
    ]);
  } finally {
    await session.close(false);
  }
}, 90_000);

test('stored log-in values are typed only into the field they belong in', async () => {
  const agentId = await agent();
  const session = await open(agentId, 'x', 'task');
  try {
    await session.goto('https://x.com/i/flow/login');
    const page = await session.observe();
    const field = (label: string) => page.elements.find((element) => element.label === label)!;
    const search = field('Search query');
    const username = field('Phone, email, or username');
    const password = field('Password');
    await expect(session.typeSecret(search.ref, 'secret', 'password')).rejects.toBeInstanceOf(
      BrowserSessionError,
    );
    await expect(session.typeSecret(search.ref, 'name', 'username')).rejects.toBeInstanceOf(
      BrowserSessionError,
    );
    await expect(session.typeSecret(username.ref, 'secret', 'password')).rejects.toBeInstanceOf(
      BrowserSessionError,
    );
    await session.typeSecret(username.ref, 'fixture-x', 'username');
    await session.typeSecret(password.ref, 'secret', 'password');
    expect(await session.page.inputValue('input[type=search]')).toBe('');
    expect(await session.page.inputValue('input[type=password]')).toBe('secret');
  } finally {
    await session.close(false);
  }
}, 60_000);
