import { afterAll, beforeAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import postgres from 'postgres';

import { planBrowserSubmit } from '@/lib/browser/submit';
import { budgetDefaults, BudgetError } from '@/lib/budgets';
import { reserveRequestQuota } from '@/lib/policy/gateway';
import { describeObservation, runBrowserAgent } from '@/lib/runtime/browser/agent';
import { browserBudget } from '@/lib/runtime/browser/budget';
import { startEgressProxy } from '@/lib/runtime/browser/egress';
import { handleBrowserLiveRequest, stopAllTakeovers } from '@/lib/runtime/browser/live';
import { browserLiveToken } from '@/lib/runtime/browser/live-token';
import {
  BrowserBusyError,
  BrowserPageError,
  BrowserSession,
  BrowserSessionError,
  openSession,
  saveOpenSessions,
  useTestBrowserNetwork,
} from '@/lib/runtime/browser/session';
import {
  browserSecretSubject,
  loadBrowserAccount,
  openBrowserProfile,
  resolveBrowserSite,
  saveBrowserProfile,
  setBrowserAccountStatus,
} from '@/lib/runtime/browser/store';
import { performBrowserWork } from '@/lib/runtime/browser/work';
import { encryptSecret } from '@/lib/runtime/secrets';
import {
  removeBrowserAccount,
  saveBrowserAccount,
  saveBrowserSite,
} from '@/lib/server/browser-mutations';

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
/** Hosts that answer every page with this status and no body, as X does to refused browsers. */
const refusals = new Map<string, number>();
let certDir = '';
let fixture: ReturnType<typeof Bun.serve> | undefined;
let proxy: { url: string; close: () => void } | undefined;
/** The global outbound pause before these tests; full control needs it released. */
let pausedBefore: boolean | undefined;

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

/** X's newer pages carry no test ids; a post's parts share an element id prefix instead. */
const newerPost = (prefix: string, author: string, id: string, text: string, quoted = '') => `
<article role="none"><div id="${prefix}-author"><a href="/${author}">Name of ${author}</a>
<a href="/${author}">@${author}</a></div><a href="/${author}/status/${id}/photo/1">Media</a>
<a id="${prefix}-time" href="/${author}/status/${id}">21h</a>
${text ? `<span id="${prefix}-text">${text}</span>` : ''}${quoted}
<button aria-label="53922 Likes. Like" onclick="fetch('/i/api/graphql/q1/FavoriteTweet',
{method:'POST'})">53K</button></article>`;
const newerPage = `<!doctype html><title>Newer</title>
${newerPost('_r_1_', 'alice', '2135014448427565210', 'First post')}
${newerPost('_r_2_', 'alice', '2135114759423078503', '', newerPost('_r_3_', 'bob', '2135000000000000000', 'Quoted'))}`;

/** The post such a page is about has no element ids at all. */
const newerOpened = `<!doctype html><title>Opened</title>
<article><a href="/alice"></a><a href="/alice">Name of alice</a><a href="/alice">@alice</a>
<div class="body"></div>${newerPost('_r_8_', 'bob', '2135000000000000000', 'Quoted').replace('<span id="_r_8_-text">', '<div lang="en" dir="auto"><span id="_r_8_-text">').replace('Quoted</span>', 'Quoted</span></div>')}
<a id="_r_80_" href="/alice/status/2135014448427565210">2:08 PM</a></article>
${newerPost('_r_9_', 'carol', '2135014450201866431', 'A reply', '<a href="/alice/status/2135014448427565210">Quote</a>')}`;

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

/** An added forum: a vote button that writes, and an analytics beacon to a third party. */
const forumPage = (title: string) => `<!doctype html><title>${title}</title>
<h1>${title}</h1>
<input aria-label="Comment">
<input type="password" aria-label="Password">
<button onclick="fetch('/vote', { method: 'POST', body: 'id=1' })">Upvote</button>
<button onclick="fetch('https://iana.org/collect', { method: 'POST', body: 'e=vote', mode: 'no-cors' })">Track</button>
<form method="post" action="/comment" onsubmit="fetch('/track', { method: 'POST', body: 'e=reply' })">
<input aria-label="Reply text" name="text"><button>Reply</button></form>
<script>document.cookie = 'forum_session=1; path=/; max-age=3600';</script>`;

/** A chat that sends over WebSockets, from the page and from every kind of worker. */
const socketScript = (from: string) => `
const socket = new WebSocket('wss://example.com/socket');
socket.onopen = () => { socket.send('ping'); socket.send('${from}'); };`;
const workerScript = (from: string) =>
  `fetch('/alive?from=${from}'); fetch('/vote', { method: 'POST', body: '${from}' }); try { ${socketScript(from)} } catch {}`;
const chatPage = `<!doctype html><title>Chat</title><iframe src="/chat-frame"></iframe>
<button onclick="chat()">Send</button><script>
function chat() { ${socketScript('click')} }
function workers() {
  new Worker('/worker.js');
  new Worker('/module.js?v=1', { type: 'module' });
  if (self.SharedWorker) new SharedWorker('/shared.js');
  const blob = URL.createObjectURL(new Blob([${JSON.stringify(
    workerScript('blob').replaceAll("fetch('/", "fetch('https://example.com/") +
      "if (self.Worker) new Worker('https://example.com/nested.js');",
  )}]));
  new Worker(blob);
  new Worker(URL.createObjectURL(new Blob([${JSON.stringify(
    "import 'https://example.com/imported.js?blob';" +
      workerScript('blob-module').replaceAll("fetch('/", "fetch('https://example.com/"),
  )}])), { type: 'module' });
  URL.revokeObjectURL(blob);
}
</script>`;
const scripts: Record<string, string> = {
  '/worker.js': workerScript('worker'),
  '/module.js': "import '/imported.js';" + workerScript('module'),
  '/imported.js': workerScript('imported'),
  '/shared.js': workerScript('shared'),
  '/nested.js': workerScript('nested'),
  '/redirected.js': workerScript('redirected'),
};
const socketMessages: string[] = [];
/** Workers that ran, whether or not they had sockets. */
const socketAlive = new Set<string>();

const pages: Record<string, Record<string, string>> = {
  'example.com': {
    '/chat': chatPage,
    '/chat-frame': `<script>${socketScript('frame')}</script>`,
    '/rejects': '<!doctype html><input type="password" aria-label="Password">',
    '/': forumPage('Forum'),
    // Captcha services add frames to a page long before they ask for anything.
    '/captcha-idle': `<!doctype html><title>Log in</title>
<input type="password" aria-label="Password">
<iframe src="/recaptcha/anchor?size=invisible" width="256" height="60"></iframe>
<iframe src="/arkoselabs/idle" width="0" height="0"></iframe>
<iframe src="/hcaptcha/idle" style="display:none"></iframe>
<div style="visibility:hidden;position:absolute;top:-10000px">
<iframe src="/recaptcha/bframe" width="400" height="580"></iframe></div>`,
    '/captcha-asks': `<!doctype html><title>Log in</title>
<iframe src="/recaptcha/anchor?size=normal" width="304" height="78"></iframe>`,
    // Fields named only by their labels, states a person sees at a glance, and frames.
    '/sign-in': `<!doctype html><title>Sign in</title>
<label for="user">Email or username</label><input id="user" type="text">
<label>Password <input type="password"></label>
<span id="code-name">Code</span><input aria-labelledby="code-name" value="123456">
<label>Find a team <input type="text" placeholder="Search"></label>
<label><input type="checkbox" checked> Remember me</label>
<button disabled>Continue</button><button style="visibility:hidden">Hidden</button>
<button><svg width="20" height="20"><title>Close</title></svg></button>
<iframe src="/frame-sign-in" width="400" height="200"></iframe>
<iframe src="/frame-sign-in?hidden" style="display:none"></iframe>
<iframe src="https://example.net/" width="400" height="200"></iframe>
<iframe src="/recaptcha/anchor" width="304" height="78"></iframe>`,
    '/frame-sign-in': `<!doctype html><p>Sign in by phone</p>
<label>Phone <input type="tel"></label>
<button onclick="document.body.append('Sent')">Send code</button>`,
    '/recaptcha/anchor': '<!doctype html><button>I am not a robot</button>',
    '/busy': `<!doctype html><title>Busy</title>${'<a href="/x">Link</a> '.repeat(130)}
<button style="position:fixed;top:10px;left:10px" onclick="document.title = 'Covered clicked'">Under</button>
<div role="dialog" style="position:fixed;inset:0;background:white">
<button onclick="this.parentElement.remove()">Accept cookies</button></div>`,
    '/popup': `<!doctype html><title>Popup</title><button>Reply</button><button>Delete</button>
<div role="dialog"><button onclick="this.parentElement.remove()">Accept cookies</button></div>`,
    '/two-buttons': `<!doctype html><title>Thread</title><button>Reply</button>
<iframe src="/frame-sign-in" width="400" height="200"></iframe>`,
    // A label with an error that does not apply yet, and a rich text box in place of a field.
    '/rich-sign-in': `<!doctype html><title>Sign in</title>
<label>Email <span style="display:none">This email is not registered</span><input></label>
<span id="name">User name</span>
<div role="textbox" contenteditable="true" aria-labelledby="name">typed value</div>`,
    '/u/other_agent': forumPage('Another agent'),
    '/thread/2': forumPage('Another thread'),
    // A script-driven form: no action of its own, it posts to an API.
    '/js-form': `<!doctype html><title>Thread</title>
<form onsubmit="event.preventDefault(); fetch('/api/posts', { method: 'POST', body: 'text=hi' })
  .then((r) => r.json()).then(() => document.title = 'Posted')">
<input aria-label="Reply text" name="text"><button>Reply</button></form>`,
    // A control outside any form that reports the click before it acts.
    '/js-button': `<!doctype html><title>Thread</title>
<div role="button" onclick="navigator.sendBeacon('/beacon', 'e=like');
  setTimeout(() => fetch('/api/like', { method: 'POST', body: 'id=1' }), 50)">Like</div>`,
    // A log-in step that asks for the code the site emailed.
    '/verify': `<!doctype html><title>Verify</title>
<form method="post" action="/verify-post"><input aria-label="Code" name="code">
<button>Verify</button></form>`,
    // A traditional form that answers its post with a redirect.
    '/prg': `<!doctype html><title>Thread</title>
<form method="post" action="/prg-post"><input aria-label="Reply text" name="text">
<button>Reply</button></form>`,
    // A form that names an action, but whose script stops it and posts to an API instead.
    '/react-form': `<!doctype html><title>Thread</title>
<form method="post" action="/posts" onsubmit="event.preventDefault();
  fetch('/api/posts', { method: 'POST', body: 'text=hi' })">
<input aria-label="Reply text" name="text"><button>Reply</button></form>`,
    // The same, with a handler that also stops the event spreading.
    '/stop-form': `<!doctype html><title>Thread</title>
<form method="post" action="/posts" onsubmit="event.preventDefault(); event.stopPropagation();
  fetch('/api/posts', { method: 'POST', body: 'text=hi' })">
<input aria-label="Reply text" name="text"><button>Reply</button></form>`,
    // A GraphQL site: the click refetches with a query, then sends the mutation.
    '/gql-like': `<!doctype html><title>Thread</title>
<div role="button" onclick="fetch('/graphql', { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ query: 'query Viewer { viewer { id } }' }) });
  setTimeout(() => fetch('/graphql', { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ query: 'mutation Like { like(id: 1) { id } }' }) }), 50)">Like</div>`,
    // A persisted-query site: neither request names its operation's kind.
    '/apq-like': `<!doctype html><title>Thread</title>
<div role="button" onclick="fetch('/graphql', { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ operationName: 'Viewer', extensions: { persistedQuery: { sha256Hash: 'a' } } }) });
  setTimeout(() => fetch('/graphql', { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ operationName: 'LikePost', extensions: { persistedQuery: { sha256Hash: 'b' } } }) }), 50)">Like</div>`,
    // A read-only GraphQL page: its content loads with a query.
    '/gql-thread': `<!doctype html><title>Thread</title><main id="posts">Loading</main>
<script>fetch('/api/graphql', { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ query: 'query Thread { posts { id } }' }) })
  .then((r) => r.json()).then(() => { document.getElementById('posts').textContent = 'First post'; });</script>`,
    // A server-action form: its action is script, never a URL.
    '/action-form': `<!doctype html><title>Thread</title>
<form action="javascript:void 0" onsubmit="event.preventDefault();
  fetch('/action-form', { method: 'POST', body: 'text=hi' })">
<input aria-label="Reply text" name="text"><button>Reply</button></form>`,
    // A form whose post finds the session expired and is sent to log in.
    '/expired': `<!doctype html><title>Thread</title>
<form method="post" action="/expired-post"><input aria-label="Reply text" name="text">
<button>Reply</button></form>`,
    '/login': `<!doctype html><title>Log in</title><input type="password" aria-label="Password">`,
    // Search over GraphQL as the agent types, and a dialog that reports being closed.
    '/graphql': `<!doctype html><title>Search</title>
<input aria-label="Search" oninput="fetch('/graphql', { method: 'POST',
  body: JSON.stringify({ query: 'query Search($q: String) { search(q: $q) { id } }', variables: { q: this.value } }) })">
<script>document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') fetch('/telemetry', { method: 'POST', body: 'e=close' });
});</script>`,
    // Typing saves a draft, and one click sends two changes.
    '/autosave': `<!doctype html><title>Draft</title>
<input aria-label="Draft" oninput="fetch('/autosave', { method: 'POST', body: this.value })">
<button onclick="fetch('/vote', { method: 'POST' }); fetch('/vote', { method: 'POST' })">Double vote</button>`,
  },
  'example.org': {
    '/': forumPage('Other site'),
    '/long': `<!doctype html><title>Long</title>${'<p>One paragraph of many.</p>'.repeat(400)}<p>The end.</p>`,
    '/links': `<!doctype html><title>Links</title><a target="_blank" href="/details">Details</a>
<button onclick="window.open('/details')">Pop up</button><a target="_blank" href="https://iana.org/">Elsewhere</a>`,
    '/details': '<!doctype html><title>Details</title><p>The details.</p>',
    '/filter': `<!doctype html><title>Hotels</title><form action="/results">
<input name="city" aria-label="City"><select name="sort" aria-label="Sort by"
onchange="document.title = this.value"><option>Newest</option><option>Cheapest</option></select>
<button>Show</button></form>`,
    '/results': '<!doctype html><title>Results</title><p>Two hotels.</p>',
    // A check for people that only a script points the frame at.
    '/script-captcha': `<!doctype html><title>Article</title><p>Text</p>
<iframe width="304" height="78"></iframe>
<script>frames[0].location.replace('https://example.net/recaptcha/anchor')</script>`,
    '/hung-frame': `<!doctype html><title>Article</title><button>Next</button>
<iframe src="https://example.net/hang" width="400" height="200"></iframe>`,
  },
  'example.net': {
    '/recaptcha/anchor': '<!doctype html><button>I am not a robot</button>',
    '/hang':
      '<!doctype html><button>Ad</button><script>setTimeout(() => { for (;;); }, 500)</script>',
    '/': `<!doctype html><title>Open page</title>
<input type="text" aria-label="Email">
<button onclick="fetch('/subscribe', { method: 'POST', body: 'e=1' })">Subscribe</button>
<script>document.cookie = 'tracker=1; path=/; max-age=3600';</script>`,
  },
  'x.com': {
    '/newer': newerPage,
    '/alice/status/2135014448427565210': newerOpened.replace(
      '<div class="body"></div>',
      '<div lang="en" dir="auto">Opened post <a href="https://t.co/a">link</a></div>',
    ),
    '/Alice/status/2135014448427565210/quote-only': newerOpened,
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
    'subjectAltName=DNS:x.com,DNS:*.x.com,DNS:reddit.com,DNS:*.reddit.com,DNS:example.com,DNS:example.org,DNS:example.net,DNS:iana.org',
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
    websocket: {
      message(_socket, message) {
        socketMessages.push(String(message));
      },
    },
    async fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname === '/socket' && server.upgrade(request, { data: undefined })) return;
      if (url.pathname === '/moved.js')
        return new Response(null, { status: 302, headers: { location: '/redirected.js' } });
      if (url.pathname === '/latin.js')
        return new Response(
          Buffer.from("fetch('/alive?from=' + '\u00e9'.charCodeAt(0));", 'latin1'),
          {
            headers: { 'content-type': 'text/javascript; charset=iso-8859-1' },
          },
        );
      const script = scripts[url.pathname];
      if (script) {
        received.push({ method: 'GET', host: '', path: url.pathname + url.search, body: '' });
        return new Response(script, {
          headers: { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' },
        });
      }
      if (url.pathname === '/alive') socketAlive.add(url.searchParams.get('from') ?? '');
      const host = (request.headers.get('host') ?? '').replace(/:\d+$/, '');
      received.push({
        method: request.method,
        host,
        path: url.pathname,
        body: request.method === 'GET' ? '' : await request.text(),
      });
      const refusal = refusals.get(host);
      if (refusal) return new Response(null, { status: refusal });
      const page = pages[host]?.[url.pathname];
      if (page) return new Response(page, { headers: { 'content-type': 'text/html' } });
      if (url.pathname.endsWith('/UserByScreenName')) {
        const { screen_name } = JSON.parse(url.searchParams.get('variables') ?? '{}');
        const ids: Record<string, string> = { alice: '11', bob: '22' };
        return Response.json({ data: { user: { result: { rest_id: ids[screen_name] } } } });
      }
      if (host === 'example.com' && url.pathname === '/comment')
        return Response.json({ comment: 'posted' });
      if (host === 'example.com' && url.pathname === '/verify-post')
        return new Response(null, { status: 303, headers: { location: '/verify' } });
      if (host === 'example.com' && url.pathname === '/prg-post')
        return new Response(null, { status: 303, headers: { location: '/prg' } });
      if (host === 'example.com' && url.pathname === '/expired-post')
        return new Response(null, { status: 302, headers: { location: '/login?next=/expired' } });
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
      requested === 443 &&
        (host === 'x.com' ||
          host.endsWith('reddit.com') ||
          ['example.com', 'example.org', 'example.net', 'iana.org'].includes(host))
        ? [{ host: '127.0.0.1', port }]
        : null,
    ),
  );
  await useTestBrowserNetwork({ proxy: proxy.url });
  pausedBefore = (await sql`select paused from controls where id = 1`)[0]?.paused;
  await sql`insert into controls (id, paused) values (1, false)
    on conflict (id) do update set paused = false`;
});

afterAll(async () => {
  if (pausedBefore === undefined) await sql`delete from controls where id = 1`;
  else await sql`update controls set paused = ${pausedBefore} where id = 1`;
  await useTestBrowserNetwork(undefined);
  proxy?.close();
  await fixture?.stop(true);
  rmSync(certDir, { recursive: true, force: true });
  for (const id of agents) {
    await sql`delete from policy_decisions where agent_id = ${id}`;
    await sql`delete from browser_steps where agent_id = ${id}`;
    await sql`delete from browser_leases where agent_id = ${id}`;
    await sql`delete from browser_profiles where agent_id = ${id}`;
    await sql`delete from browser_accounts where agent_id = ${id}`;
    await sql`delete from usage_counters where agent_id = ${id}`;
    await sql`delete from agents where id = ${id}`;
  }
  await sql`delete from audit where actor = ${actor}`;
  await sql.end();
});

async function agent() {
  const id = randomUUID();
  agents.push(id);
  await sql`insert into agents (id, name, mission, lifecycle)
    values (${id}, ${'Browser fixture ' + id}, 'Test the browser.', 'live')`;
  return id;
}

async function account(agentId: string, site: 'x' | 'reddit') {
  await sql`insert into browser_accounts (agent_id, site, username, handle, encrypted_password)
    values (${agentId}, ${site}, ${'fixture-' + site}, ${'fixture_' + site}, 'unused')`;
}

async function open(
  agentId: string,
  key: string,
  purpose: 'task' | 'submit' | 'login' | 'takeover',
  submission?: Parameters<typeof BrowserSession.open>[0]['submission'],
  mayWrite = true,
) {
  const site = await resolveBrowserSite(agentId, key);
  if (!site) throw new Error(`${key} is not one of the agent's sites.`);
  return BrowserSession.open({
    agentId,
    site,
    purpose,
    holder: `test:${randomUUID()}`,
    signal: new AbortController().signal,
    waitMs: 2000,
    submission,
    mayWrite,
  });
}

async function addedSite(
  agentId: string,
  domain: string,
  writeMode: 'read' | 'ask' | 'full',
  writesPerHour = 10,
) {
  await sql`insert into browser_sites (agent_id, domain, home_url, write_mode, writes_per_hour)
    values (${agentId}, ${domain}, ${`https://${domain}/`}, ${writeMode}, ${writesPerHour})`;
}

async function control(session: BrowserSession, label: string) {
  const page = await session.observe();
  const element = page.elements.find((entry) => entry.label === label);
  if (!element) throw new Error(`No ${label} control.`);
  return element.ref;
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

test('browsing X sends only requests known to load content', async () => {
  const agentId = await agent();
  await account(agentId, 'x');
  const session = await open(agentId, 'x', 'task');
  try {
    await session.goto('https://x.com/alice/status/100');
    expect(await pagePost(session, '/i/api/graphql/q1/HomeTimeline')).toBe('sent');
    for (const path of [
      '/i/api/graphql/q1/HomeTimelineSettingsUpdate',
      '/i/api/graphql/q1/SomeNewMutation',
      '/i/api/2/notifications/all/last_seen_cursor.json',
      '/i/api/1.1/onboarding/task.json',
      '/i/api/3/anything',
    ])
      expect(await pagePost(session, path)).toBe('blocked');
    // Log-in endpoints open only while the agent logs in; account changes stay closed even then.
    await session.duringLogin(async () => {
      expect(await pagePost(session, '/i/api/1.1/onboarding/task.json')).toBe('sent');
      expect(await pagePost(session, '/i/api/1.1/account/update_profile.json')).toBe('blocked');
      expect(await pagePost(session, '/i/api/graphql/q1/CreateTweet')).toBe('blocked');
    });
  } finally {
    await session.close();
  }
});

function live(agentId: string, method: string, path: string, body?: unknown, signal?: AbortSignal) {
  return handleBrowserLiveRequest(
    new Request(`http://worker/agents/${agentId}/${path}`, {
      method,
      headers: { 'x-orbit-live-token': browserLiveToken({ agentId, method, path }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    }),
  );
}

/** Read an agent's live view and wait for events on it. */
async function watch(agentId: string) {
  const stop = new AbortController();
  const response = await live(agentId, 'GET', 'stream', undefined, stop.signal);
  const events: { event: string; data: string }[] = [];
  const reading = (async () => {
    let text = '';
    const decoder = new TextDecoder();
    for await (const chunk of response.body!) {
      text += decoder.decode(chunk, { stream: true });
      const parts = text.split('\n\n');
      text = parts.pop()!;
      for (const part of parts) {
        const match = /^event: (\w+)\ndata: (.*)$/.exec(part);
        if (match) events.push({ event: match[1], data: match[2] });
      }
    }
  })();
  return {
    events,
    frames: () => events.filter(({ event }) => event === 'frame'),
    async until(ready: () => boolean) {
      const deadline = Date.now() + 10_000;
      while (!ready()) {
        if (Date.now() > deadline) throw new Error('The live view did not get there in time.');
        await Bun.sleep(50);
      }
    },
    async close() {
      stop.abort();
      await reading;
    },
  };
}

const jpegSize = (data: string) => {
  const bytes = Buffer.from(data, 'base64');
  for (let at = 2; at < bytes.length; at += 2 + bytes.readUInt16BE(at + 2))
    if (bytes[at + 1] >= 0xc0 && bytes[at + 1] <= 0xc2)
      return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
};

test('the browser runs with a window and streams what it shows across sessions', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'read');
  const view = await watch(agentId);
  try {
    await view.until(() => view.events.length > 0);
    expect(view.events).toEqual([{ event: 'status', data: '{"session":null}' }]);
    // Two sessions in turn: the stream outlives each, and a page change paints a new frame.
    for (let round = 0; round < 2; round++) {
      view.events.length = 0;
      const session = await open(agentId, 'example.com', 'task');
      try {
        await session.goto('https://example.com/');
        expect(await session.page.evaluate(() => navigator.userAgent)).not.toContain('Headless');
        await view.until(() => view.frames().length > 0);
        expect(view.events[0].event).toBe('status');
        await view.until(() => view.events.some(({ data }) => data.includes('"title":"Forum"')));
        await Bun.sleep(500);
        const before = view.frames().length;
        await session.page.evaluate(() => (document.body.style.background = 'red'));
        await view.until(() => view.frames().length > before);
        expect(jpegSize(view.frames().at(-1)!.data)).toEqual({ width: 1280, height: 900 });
      } finally {
        await session.close(false);
      }
      await view.until(() => view.events.at(-1)?.data === '{"session":null}');
    }
  } finally {
    await view.close();
  }
}, 60_000);

test('two agents’ windows stream at once, though one covers the other', async () => {
  const agentIds = [await agent(), await agent()];
  const views = await Promise.all(agentIds.map(watch));
  const sessions: BrowserSession[] = [];
  // Browsing leaves one slot free, so two agents need three.
  const limit = process.env.BROWSER_MAX_SESSIONS;
  process.env.BROWSER_MAX_SESSIONS = '3';
  try {
    for (const agentId of agentIds) {
      await addedSite(agentId, 'example.com', 'read');
      sessions.push(await open(agentId, 'example.com', 'task'));
      await sessions.at(-1)!.goto('https://example.com/');
    }
    for (const [index, session] of sessions.entries()) {
      await views[index].until(() => views[index].frames().length > 0);
      await Bun.sleep(500);
      const before = views[index].frames().length;
      await session.page.evaluate(() => (document.body.style.background = 'red'));
      await views[index].until(() => views[index].frames().length > before);
    }
  } finally {
    if (limit === undefined) delete process.env.BROWSER_MAX_SESSIONS;
    else process.env.BROWSER_MAX_SESSIONS = limit;
    await Promise.all(sessions.map((session) => session.close(false)));
    await Promise.all(views.map((view) => view.close()));
  }
}, 60_000);

test('an administrator takes over the page the agent is on, but not an approved action', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'full');
  const takeover = { site: 'example.com', admin: actor };
  const session = await open(agentId, 'example.com', 'task');
  const view = await watch(agentId);
  try {
    await session.goto('https://example.com/thread/2');
    expect((await live(agentId, 'POST', 'takeover', takeover)).status).toBe(200);
    expect(session.isClosed).toBe(true);
    expect(session.closedReason).toContain('administrator took over');
    const steps = await sql`select url from browser_steps
      where agent_id = ${agentId} and action = 'takeover started'`;
    expect(steps.map(({ url }) => url as string)).toEqual(['https://example.com/thread/2']);
    await view.until(() => view.events.some(({ data }) => data.includes('"takeover"')));
    const input = (...events: unknown[]) => live(agentId, 'POST', 'takeover/input', { events });
    const shows = (text: string) =>
      view.until(() =>
        view.events.findLast(({ event }) => event === 'status')!.data.includes(text),
      );
    // A real mouse and keyboard: click a field, type, select it all and copy it.
    const { page } = openSession(agentId)!;
    const box = (await page.getByLabel('Comment').boundingBox())!;
    const at = { x: box.x + 5, y: box.y + 5, button: 'left', clicks: 1 };
    const clicked = await input({ type: 'down', ...at }, { type: 'up', ...at });
    expect(await clicked.json()).toEqual({ cursor: 'text' });
    await input({ type: 'text', text: 'h' }, { type: 'text', text: 'ello wörld' });
    const copied = await input({ type: 'key', key: 'Control+a' }, { type: 'copy' });
    expect(await copied.json()).toEqual({ copied: 'hello wörld' });
    // The address bar, history, and a tab the page opens.
    await input({ type: 'open', address: 'example.com' });
    await shows('"url":"https://example.com/","title":"Forum","active":true}],"back":true');
    await input({ type: 'back' });
    await shows('/thread/2","title":"Another thread","active":true}],"back":');
    expect((await input({ type: 'open', address: 'https://127.0.0.1/' })).status).toBe(409);
    await page.evaluate(() => void window.open('/u/other_agent'));
    await shows('"title":"Another agent","active":true');
    await input({ type: 'close-tab', tab: 2 });
    await shows('"title":"Another thread","active":true}]');
    expect((await live(agentId, 'DELETE', 'takeover')).status).toBe(204);
    await view.until(() => view.events.at(-1)?.data === '{"session":null}');

    const submit = await open(agentId, 'example.com', 'submit');
    try {
      const refused = await live(agentId, 'POST', 'takeover', takeover);
      expect(refused.status).toBe(409);
      expect(submit.isClosed).toBe(false);
    } finally {
      await submit.close(false);
    }
  } finally {
    await view.close();
    await stopAllTakeovers();
    await session.close(false);
  }
}, 60_000);

test('a paused agent’s open session closes, and an administrator’s takeover does not', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'read');
  const site = (await resolveBrowserSite(agentId, 'example.com'))!;
  const takeoverAgent = await agent();
  const [session, takeover] = await Promise.all([
    open(agentId, 'example.com', 'task'),
    BrowserSession.open({
      agentId: takeoverAgent,
      site,
      purpose: 'takeover',
      holder: 'test:takeover',
      signal: new AbortController().signal,
    }),
  ]);
  try {
    await sql`update agents set lifecycle = 'paused' where id in (${agentId}, ${takeoverAgent})`;
    await Bun.sleep(4500);
    expect(session.isClosed).toBe(true);
    expect(takeover.isClosed).toBe(false);
  } finally {
    await session.close();
    await takeover.close();
  }
}, 15_000);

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

test('browsing leaves a slot free for an approved action', async () => {
  const limit = process.env.BROWSER_MAX_SESSIONS;
  process.env.BROWSER_MAX_SESSIONS = '2';
  const [one, two, three] = [await agent(), await agent(), await agent()];
  const first = await open(one, 'x', 'task');
  let browsing = false;
  const second = open(two, 'x', 'task').then((session) => {
    browsing = true;
    return session;
  });
  try {
    const approved = plan({
      site: 'x',
      kind: 'reply',
      target: 'https://x.com/alice/status/100',
      text: 'Approved reply',
    });
    await (await open(three, 'x', 'submit', approved)).close(false);
    expect(browsing).toBe(false);
  } finally {
    await first.close(false);
    await (await second).close(false);
    if (limit === undefined) delete process.env.BROWSER_MAX_SESSIONS;
    else process.env.BROWSER_MAX_SESSIONS = limit;
  }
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
  expect(
    (await openBrowserProfile(agentId)).state?.cookies?.map(({ name }) => name).sort(),
  ).toEqual(['auth_token', 'reddit_session']);
  expect(await removeBrowserAccount(actor, agentId, 'x')).toMatchObject({
    message: expect.any(String),
  });
  expect((await openBrowserProfile(agentId)).state?.cookies?.map(({ name }) => name)).toEqual([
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
  expect((await openBrowserProfile(agentId)).state?.cookies?.map(({ name }) => name)).toEqual([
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

test('the browser model runs without forced tool choice and keeps a plain-text ending', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'read');
  const bodies: { tool_choice?: unknown }[] = [];
  // OpenRouter has no endpoint for forced tool choice on models that reject it, current Claude
  // models among them, and answers 404 as below.
  const model = (message: Record<string, unknown>) =>
    Response.json({
      id: randomUUID(),
      object: 'chat.completion',
      created: 0,
      model: 'test/model',
      choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
  const replies = [
    model({
      content: null,
      tool_calls: [
        {
          id: 'call_1',
          type: 'function',
          function: {
            name: 'finish',
            arguments: JSON.stringify({ status: 'done', summary: 'Read it.', findings: 'Upvote' }),
          },
        },
      ],
    }),
    model({ content: 'The page lists one post.' }),
  ];
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { tool_choice?: unknown };
    bodies.push(body);
    if (body.tool_choice === 'required')
      return Response.json(
        {
          error: {
            code: 404,
            message: "No endpoints found that support the provided 'tool_choice' value.",
          },
        },
        { status: 404 },
      );
    return replies.shift()!;
  }) as typeof fetch;
  for (const expected of [
    { status: 'done', summary: 'Read it.', findings: 'Upvote' },
    {
      status: 'failed',
      summary: 'The browser model stopped without calling finish.',
      findings: 'The page lists one post.',
    },
  ]) {
    const session = await open(agentId, 'example.com', 'task');
    try {
      await session.goto('https://example.com/');
      const result = await runBrowserAgent({
        session,
        mode: 'task',
        goal: 'Read the front page.',
        apiKey: 'test',
        profile: { modelId: 'test/model', maxOutputTokens: 1000 },
        maxSteps: 5,
        signal: new AbortController().signal,
        fetchImpl,
      });
      expect(result).toMatchObject(expected);
    } finally {
      await session.close(false);
    }
  }
  expect(bodies.map((body) => body.tool_choice)).toEqual(['auto', 'auto']);
}, 30_000);

test('browser work reserves a few calls at a time and is charged only what it used', async () => {
  // $1 a call worst case, $6 a day. The old worst case for five steps with a log-in was $11.
  const perCallMicros = 1_000_000;
  const agentId = await agent();
  await sql`update agents set budgets = ${sql.json({ ...budgetDefaults, dailySpendCents: 600 })}
    where id = ${agentId}`;
  await addedSite(agentId, 'example.com', 'read');
  const usage = async () => {
    const [row] = await sql`select spend_micros, requests from usage_counters
      where agent_id = ${agentId} and period = 'day'`;
    return { spend: Number(row?.spend_micros ?? 0), requests: Number(row?.requests ?? 0) };
  };
  const observe = { id: 'o', type: 'function', function: { name: 'observe', arguments: '{}' } };
  const finish = {
    id: 'f',
    type: 'function',
    function: { name: 'finish', arguments: JSON.stringify({ status: 'done', summary: 'Read.' }) },
  };
  const run = async (turns: (typeof observe)[][]) => {
    let providerCalls = 0;
    const fetchImpl = (async () => {
      providerCalls++;
      return Response.json({
        id: randomUUID(),
        object: 'chat.completion',
        created: 0,
        model: 'test/model',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: null, tool_calls: turns.shift() },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    }) as unknown as typeof fetch;
    const budget = browserBudget({
      perCallMicros,
      reserve: (upperBound, calls) =>
        reserveRequestQuota(agentId, upperBound, { providerCalls: calls }),
    });
    await budget.beforeCall();
    const session = await open(agentId, 'example.com', 'task');
    try {
      await session.goto('https://example.com/');
      return await runBrowserAgent({
        session,
        mode: 'task',
        goal: 'Read the front page.',
        apiKey: 'test',
        profile: { modelId: 'test/model', maxOutputTokens: 1000 },
        maxSteps: 10,
        signal: new AbortController().signal,
        beforeCall: budget.beforeCall,
        afterCall: budget.afterCall,
        fetchImpl,
      }).then(
        (result) => ({ result, providerCalls }),
        (error: unknown) => ({ error, providerCalls }),
      );
    } finally {
      await session.close(false);
      await budget.settle();
    }
  };

  // A short task fits its first reservation and is charged its two calls.
  const short = await run([[observe], [finish]]);
  expect(short).toMatchObject({ result: { status: 'done' }, providerCalls: 2 });
  expect(await usage()).toEqual({ spend: 2_000_000, requests: 2 });

  // A long one tops up after four calls; the next top-up would pass the cap, so it stops there
  // without making the call, and is charged the calls it made.
  const long = await run([[observe], [observe], [observe], [observe], [observe], [finish]]);
  expect(long.providerCalls).toBe(4);
  expect(long).toMatchObject({ error: expect.any(BudgetError) });
  expect(await usage()).toEqual({ spend: 6_000_000, requests: 6 });
}, 30_000);

test('the browser model’s actions in one turn run in order and log their own changes', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'full');
  const session = await open(agentId, 'example.com', 'task');
  try {
    await session.goto('https://example.com/prg');
    const page = await session.observe();
    const ref = (label: string) => page.elements.find((entry) => entry.label === label)!.ref;
    const call = (id: string, name: string, input: Record<string, unknown>) => ({
      id,
      type: 'function',
      function: { name, arguments: JSON.stringify(input) },
    });
    const turns = [
      // Typing takes longer than a click, so run together the click would post an empty form.
      [
        call('a', 'type_text', { ref: ref('Reply text'), text: 'Typed first.' }),
        call('b', 'click', { ref: ref('Reply') }),
      ],
      [call('c', 'finish', { status: 'done', summary: 'Posted.' })],
    ];
    const fetchImpl = (async () =>
      Response.json({
        id: randomUUID(),
        object: 'chat.completion',
        created: 0,
        model: 'test/model',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: null, tool_calls: turns.shift() },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      })) as unknown as typeof fetch;
    received.length = 0;
    const result = await runBrowserAgent({
      session,
      mode: 'task',
      goal: 'Reply on the thread.',
      apiKey: 'test',
      profile: { modelId: 'test/model', maxOutputTokens: 1000 },
      maxSteps: 5,
      signal: new AbortController().signal,
      fetchImpl,
    });
    expect(result.status).toBe('done');
    expect(writes('/prg-post').map((request) => request.body)).toEqual(['text=Typed+first.']);
    const steps = await sql`select action, detail from browser_steps
      where agent_id = ${agentId} and action in ('type text', 'click') order by step`;
    expect(steps.map((row) => [row.action, row.detail.writes ?? 0])).toEqual([
      ['type text', 0],
      ['click', 1],
    ]);
  } finally {
    await session.close(false);
  }
}, 30_000);

/** A fake OpenRouter that answers each request with the next turn's tool calls. */
function scriptedModel(turns: { name: string; input: Record<string, unknown> }[][]) {
  return (async () =>
    Response.json({
      id: randomUUID(),
      object: 'chat.completion',
      created: 0,
      model: 'test/model',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: null,
            tool_calls: (turns.shift() ?? []).map(({ name, input }) => ({
              id: randomUUID(),
              type: 'function',
              function: { name, arguments: JSON.stringify(input) },
            })),
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    })) as unknown as typeof fetch;
}

test('after ready, the page stays as handed over and a later finish cannot cancel it', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'ask');
  const session = await open(agentId, 'example.com', 'submit');
  try {
    await session.goto('https://example.com/');
    const reply = await control(session, 'Reply');
    const upvote = await control(session, 'Upvote');
    received.length = 0;
    const result = await runBrowserAgent({
      session,
      mode: 'submit',
      goal: 'Reply on the thread.',
      apiKey: 'test',
      profile: { modelId: 'test/model', maxOutputTokens: 1000 },
      maxSteps: 5,
      signal: new AbortController().signal,
      // One turn: hand over Reply, then try to click something else and give up.
      fetchImpl: scriptedModel([
        [
          { name: 'ready', input: { ref: reply } },
          { name: 'click', input: { ref: upvote } },
          { name: 'finish', input: { status: 'failed', summary: 'Changed my mind.' } },
        ],
      ]),
    });
    expect(result.readyRef).toBe(reply);
    expect(result.status).toBe('done');
    const steps = await sql`select action from browser_steps
      where session_id = ${session.sessionId} order by step`;
    expect(steps.map((row) => row.action)).not.toContain('click');
    expect(steps.map((row) => row.action)).not.toContain('finish');
    expect(received.filter((request) => request.method !== 'GET')).toEqual([]);
  } finally {
    await session.close(false);
  }
}, 30_000);

test('after finish, a ready or another step in the same turn is refused', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'ask');
  const session = await open(agentId, 'example.com', 'submit');
  try {
    await session.goto('https://example.com/');
    const reply = await control(session, 'Reply');
    const upvote = await control(session, 'Upvote');
    received.length = 0;
    const result = await runBrowserAgent({
      session,
      mode: 'submit',
      goal: 'Reply on the thread.',
      apiKey: 'test',
      profile: { modelId: 'test/model', maxOutputTokens: 1000 },
      maxSteps: 5,
      signal: new AbortController().signal,
      fetchImpl: scriptedModel([
        [
          { name: 'finish', input: { status: 'failed', summary: 'The thread is locked.' } },
          { name: 'ready', input: { ref: reply } },
          { name: 'click', input: { ref: upvote } },
        ],
      ]),
    });
    expect(result.status).toBe('failed');
    expect(result.readyRef).toBeUndefined();
    const steps = await sql`select action from browser_steps
      where session_id = ${session.sessionId} order by step`;
    expect(steps.map((row) => row.action)).not.toContain('ready');
    expect(steps.map((row) => row.action)).not.toContain('click');
    expect(received.filter((request) => request.method !== 'GET')).toEqual([]);
  } finally {
    await session.close(false);
  }
}, 30_000);

test('posts on X pages without test ids are read, and their Like is still refused', async () => {
  const agentId = await agent();
  await account(agentId, 'x');
  const session = await open(agentId, 'x', 'task');
  try {
    await session.goto('https://x.com/newer');
    const page = await session.observe();
    expect(page.posts.map(({ authorHandle, id, text }) => [authorHandle, id, text])).toEqual([
      ['alice', '2135014448427565210', 'First post'],
      ['alice', '2135114759423078503', ''],
      ['bob', '2135000000000000000', 'Quoted'],
    ]);
    expect(page.posts[0]).toMatchObject({
      url: 'https://x.com/alice/status/2135014448427565210',
      authorName: 'Name of alice',
    });
    expect(page.posts[0].createdAt).toStartWith('2026-12-21');
    received.length = 0;
    await expect(session.click(await control(session, '53922 Likes. Like'))).rejects.toThrow(
      'Browsing cannot publish',
    );
    expect(received.filter(({ method }) => method !== 'GET')).toEqual([]);
    expect(page.hasSession).toBe(false);
    for (const [path, text] of [
      ['alice/status/2135014448427565210', 'Opened post link'],
      ['Alice/status/2135014448427565210/quote-only', ''],
    ]) {
      await session.goto('https://x.com/' + path);
      const { posts } = await session.observe();
      expect(posts.map((post) => [post.authorName, post.id, post.text])).toEqual([
        ['Name of alice', '2135014448427565210', text],
        ['Name of bob', '2135000000000000000', 'Quoted'],
        ['Name of carol', '2135014450201866431', 'A reply'],
      ]);
    }
  } finally {
    await session.close(false);
  }
}, 30_000);

test('only a captcha the page shows counts as a human check', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'read');
  const session = await open(agentId, 'example.com', 'login');
  try {
    await session.goto('https://example.com/captcha-idle');
    expect((await session.observe()).challenge).toBe(false);
    await session.goto('https://example.com/captcha-asks');
    expect((await session.observe()).challenge).toBe(true);
  } finally {
    await session.close(false);
  }
}, 30_000);

test('a page is read as a person sees it, with its own frames', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'read');
  const session = await open(agentId, 'example.com', 'login');
  try {
    await session.goto('https://example.com/sign-in');
    const seen = await session.observe();
    const labels = seen.elements.map(({ label }) => label);
    expect(labels).toEqual([
      'Email or username',
      'Password',
      'Code',
      'Find a team (Search)',
      'Remember me',
      'Continue',
      'Close',
      'Phone',
      'Send code',
    ]);
    const find = (label: string) => seen.elements.find((element) => element.label === label)!;
    expect(find('Continue').disabled).toBe(true);
    expect(find('Remember me').checked).toBe(true);
    expect(find('Code').filled).toBe(true);
    expect(find('Phone').embedded).toBe(true);
    expect(new Set(seen.elements.map(({ ref }) => ref)).size).toBe(seen.elements.length);
    expect(seen.embeddedText).toContain('Sign in by phone');

    // What a field holds never reaches the model, as it can be a log-in value.
    const described = describeObservation(seen);
    expect(described).toContain('button (disabled): Continue');
    expect(described).toContain('input:text (filled in): Code');
    expect(described).not.toContain('123456');

    // Either name of a field can tell that it searches.
    await expect(
      session.typeSecret(find('Find a team (Search)').ref, 'user', 'username'),
    ).rejects.toThrow('not a search');
    await session.typeSecret(find('Phone').ref, '5550100', 'username');
    await session.click(find('Send code').ref);
    expect((await session.observe()).embeddedText).toContain('Sent');
  } finally {
    await session.close(false);
  }
}, 30_000);

test('a click that cannot land says why, and a popup is listed before a long page', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'read');
  const session = await open(agentId, 'example.com', 'task');
  try {
    await session.goto('https://example.com/busy');
    const busy = await session.observe();
    expect(busy.elements[0]).toMatchObject({ label: 'Accept cookies', popup: true });
    expect(busy.omitted).toBe(12);
    await session.click(busy.elements[0].ref);
    expect((await session.observe()).elements.some(({ popup }) => popup)).toBe(false);

    await session.goto('https://example.com/sign-in');
    const button = (await session.observe()).elements.find(({ label }) => label === 'Continue')!;
    await expect(session.click(button.ref)).rejects.toThrow('disabled');
    await session.page.evaluate(() => {
      document.querySelector('button')!.disabled = false;
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div style="position:fixed;inset:0;background:white">Banner</div>',
      );
    });
    await expect(session.click(button.ref)).rejects.toThrow('covers that control');
  } finally {
    await session.close(false);
  }
}, 60_000);

test('a control keeps its number, and no number passes to another control', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'read');
  const session = await open(agentId, 'example.com', 'task');
  try {
    await session.goto('https://example.com/popup');
    const before = await session.observe();
    const ref = (label: string) => before.elements.find((entry) => entry.label === label)!.ref;
    await session.click(ref('Accept cookies'));
    const after = await session.observe();
    expect(after.elements.map((entry) => [entry.label, entry.ref])).toEqual([
      ['Reply', ref('Reply')],
      ['Delete', ref('Delete')],
    ]);
    await expect(session.click(ref('Accept cookies'))).rejects.toThrow('gone');
    // The same element with another meaning, and another page, take new numbers.
    await session.page.evaluate(() => (document.querySelector('button')!.textContent = 'Remove'));
    await session.observe();
    await expect(session.click(ref('Reply'))).rejects.toThrow('gone');
    await session.goto('https://example.com/two-buttons');
    await session.observe();
    await expect(session.click(ref('Delete'))).rejects.toThrow('gone');
  } finally {
    await session.close(false);
  }
}, 30_000);

test('hidden errors stay out of a field’s name, and log-in values out of rich text', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'read');
  const session = await open(agentId, 'example.com', 'login');
  try {
    await session.goto('https://example.com/rich-sign-in');
    const { elements } = await session.observe();
    expect(elements.map(({ label }) => label)).toEqual(['Email', 'User name']);
    expect(elements[1].filled).toBe(true);
    await expect(session.typeSecret(elements[1].ref, 'scout', 'username')).rejects.toThrow(
      'real form fields',
    );
    await session.typeSecret(elements[0].ref, 'scout', 'username');
  } finally {
    await session.close(false);
  }
}, 30_000);

test('frames of any origin neither hide a captcha nor hold up the page', async () => {
  const session = await open(await agent(), 'web', 'task');
  try {
    await session.goto('https://example.org/script-captcha');
    const captcha = await session.observe();
    expect(captcha.challenge).toBe(true);
    expect(captcha.elements).toEqual([]);

    await session.goto('https://example.org/hung-frame');
    await new Promise((resolve) => setTimeout(resolve, 700));
    const started = Date.now();
    const page = await session.observe();
    expect(Date.now() - started).toBeLessThan(2500);
    expect(page.elements.map(({ label }) => label)).toEqual(['Next']);
  } finally {
    await session.close(false);
  }
}, 60_000);

test('the model may choose another control after handing over one in a frame', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'ask');
  const session = await open(agentId, 'example.com', 'submit');
  try {
    await session.goto('https://example.com/two-buttons');
    const framed = await control(session, 'Send code');
    const reply = await control(session, 'Reply');
    const result = await runBrowserAgent({
      session,
      mode: 'submit',
      goal: 'Reply on the thread.',
      apiKey: 'test',
      profile: { modelId: 'test/model', maxOutputTokens: 1000 },
      maxSteps: 5,
      signal: new AbortController().signal,
      fetchImpl: scriptedModel([
        [{ name: 'ready', input: { ref: framed } }],
        [{ name: 'ready', input: { ref: reply } }],
      ]),
    });
    expect(result).toMatchObject({ status: 'done', readyRef: reply });
  } finally {
    await session.close(false);
  }
}, 30_000);

test('an emailed log-in code is typed before the next action in the same turn', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'read');
  await sql`insert into browser_accounts (agent_id, site, username, handle, encrypted_password)
    values (${agentId}, 'example.com', 'fixture-forum', 'fixture_forum', 'unused')`;
  const [thread] = await sql`insert into email_threads (agent_id) values (${agentId}) returning id`;
  await sql`insert into email_messages (agent_id, thread_id, resend_email_id, event, received_at, sender, subject, body)
    values (${agentId}, ${thread.id}, ${randomUUID()}, '{}', now(), 'noreply@example.com',
      'Your verification code', 'Your code is 482913.')`;
  const site = (await resolveBrowserSite(agentId, 'example.com'))!;
  const session = await BrowserSession.open({
    agentId,
    site,
    purpose: 'login',
    holder: `test:${randomUUID()}`,
    signal: new AbortController().signal,
    waitMs: 2000,
  });
  try {
    await session.goto('https://example.com/verify');
    const code = await control(session, 'Code');
    const verify = await control(session, 'Verify');
    received.length = 0;
    await runBrowserAgent({
      session,
      mode: 'login',
      goal: 'Log in.',
      apiKey: 'test',
      profile: { modelId: 'test/model', maxOutputTokens: 1000 },
      maxSteps: 3,
      signal: new AbortController().signal,
      account: await loadBrowserAccount(agentId, 'example.com'),
      fetchImpl: scriptedModel([
        [
          { name: 'type_secret', input: { ref: code, secret: 'emailed_code' } },
          { name: 'click', input: { ref: verify } },
        ],
        [{ name: 'finish', input: { status: 'done', summary: 'Verified.' } }],
      ]),
    });
    expect(writes('/verify-post').map((request) => request.body)).toEqual(['code=482913']);
  } finally {
    await session.close(false);
  }
}, 30_000);

test('log-in stops typing a password the site keeps rejecting', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'read');
  const id = randomUUID();
  await sql`insert into browser_accounts (id, agent_id, site, username, handle, encrypted_password)
    values (${id}, ${agentId}, 'example.com', 'fixture-forum', 'fixture_forum',
      ${encryptSecret(browserSecretSubject.password(id), 'rejected')})`;
  const site = (await resolveBrowserSite(agentId, 'example.com'))!;
  const session = await BrowserSession.open({
    agentId,
    site,
    purpose: 'login',
    holder: `test:${randomUUID()}`,
    signal: new AbortController().signal,
    waitMs: 2000,
  });
  try {
    await session.goto('https://example.com/rejects');
    const ref = await control(session, 'Password');
    const attempt = [{ name: 'type_secret', input: { ref, secret: 'password' } }];
    await runBrowserAgent({
      session,
      mode: 'login',
      goal: 'Log in.',
      apiKey: 'test',
      profile: { modelId: 'test/model', maxOutputTokens: 1000 },
      maxSteps: 4,
      signal: new AbortController().signal,
      account: await loadBrowserAccount(agentId, 'example.com'),
      fetchImpl: scriptedModel([attempt, attempt, attempt, attempt]),
    });
    const [{ typed }] = await sql`select count(*)::int as typed from browser_steps
      where session_id = ${session.sessionId} and action = 'type secret'`;
    expect(typed).toBe(2);
  } finally {
    await session.close(false);
  }
}, 30_000);

test('a password that did not work is not tried again until an administrator acts', async () => {
  const id = await agent();
  await addedSite(id, 'example.com', 'read');
  await sql`update browser_sites set home_url = 'https://example.com/rejects' where agent_id = ${id}`;
  await sql`update agents set enabled_tools = '["browser.task"]',
    budgets = ${sql.json({ ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null })}
    where id = ${id}`;
  await sql`insert into agent_configurations (agent_id, version, config, actor)
    select ${id}, 1, config || '{"name":"Held"}', ${actor} from templates where id = 'sales'`;
  const login = {
    agentId: id,
    site: 'example.com',
    username: 'fixture-forum',
    handle: 'fixture_forum',
    removeTotp: false,
    disclosed: true,
  };
  await saveBrowserAccount(actor, { ...login, password: 'rejected' });
  const saved = async () => (await loadBrowserAccount(id, 'example.com'))!;
  const key = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'test-key';
  let calls = 0;
  type Turn = { name: string; input: Record<string, unknown> }[] | 'cut off';
  const visit = (...turns: Turn[]) => {
    const cutOff = turns.indexOf('cut off');
    const model = scriptedModel(turns.filter((turn) => turn !== 'cut off'));
    calls = 0;
    return performBrowserWork({
      agentId: id,
      site: 'example.com',
      mode: 'task',
      goal: 'Read the forum.',
      holder: `test:${randomUUID()}`,
      maxSteps: 3,
      signal: new AbortController().signal,
      requiredTool: 'browser.task',
      fetchImpl: Object.assign(
        (...args: Parameters<typeof fetch>) => {
          if (!String(args[0] instanceof Request ? args[0].url : args[0]).includes('/chat/'))
            return Promise.resolve(new Response(null, { status: 404 }));
          if (calls++ === cutOff) return Promise.resolve(new Response(null, { status: 500 }));
          return model(...args);
        },
        { preconnect: fetch.preconnect },
      ),
    });
  };
  const giveUp = [{ name: 'finish', input: { status: 'failed', summary: 'Wrong password.' } }];
  const typePassword = [{ name: 'type_secret', input: { ref: 1, secret: 'password' } }];
  try {
    // The password never went in, so the next visit may log in.
    expect((await visit(giveUp)).status).toBe('needs_login');
    expect((await saved()).status).toBe('needs_login');

    expect((await visit(typePassword, giveUp)).status).toBe('needs_login');
    expect(calls).toBe(2);
    const old = await saved();
    expect(old).toMatchObject({ status: 'rejected', statusDetail: 'Wrong password.' });

    const held = await visit(typePassword);
    expect(held.status).toBe('needs_login');
    expect(held.summary).toContain('stopped logging in');
    expect(calls).toBe(0);

    // Settings that do not touch the log-in keep it held; a new password releases it.
    await saveBrowserAccount(actor, login);
    expect((await saved()).status).toBe('rejected');
    await saveBrowserAccount(actor, { ...login, password: 'new' });
    expect((await saved()).status).toBe('unknown');

    // An attempt with the old password that ends late does not hold the new one.
    await setBrowserAccountStatus(old, 'rejected', 'Wrong password.');
    expect((await saved()).status).toBe('unknown');

    // So does a new authenticator key.
    await setBrowserAccountStatus(await saved(), 'rejected', 'Wrong code.');
    await saveBrowserAccount(actor, { ...login, totpSecret: 'JBSWY3DPEHPK3PXP' });
    expect((await saved()).status).toBe('unknown');

    // A log-in cut off after the password went in gets one more try, then waits too.
    await visit(typePassword, 'cut off').catch(() => undefined);
    expect((await saved()).status).toBe('needs_login');
    await visit(typePassword, 'cut off').catch(() => undefined);
    expect((await saved()).status).toBe('rejected');

    // A corrected page releases it, since a wrong one can be why the log-in failed.
    const site = { agentId: id, domain: 'example.com', writeMode: 'read' as const, add: false };
    await saveBrowserSite(actor, {
      ...site,
      homeUrl: 'https://example.com/rejects',
      loginUrl: 'https://example.com/',
      writesPerHour: 10,
    });
    expect((await saved()).status).toBe('unknown');

    // A run that waited for the browser sees what happened to the account meanwhile.
    const busy = await open(id, 'example.com', 'task');
    const waited = visit(typePassword);
    await Bun.sleep(1000);
    await setBrowserAccountStatus(await saved(), 'rejected', 'Wrong password.');
    await busy.close(false);
    expect((await waited).summary).toContain('stopped logging in');
    expect(calls).toBe(0);

    // A takeover that ends by itself, without a sign-in, keeps the hold; handing back lifts it.
    await setBrowserAccountStatus(await saved(), 'rejected', 'Wrong password.');
    const takeover = { site: 'example.com', admin: actor };
    expect((await live(id, 'POST', 'takeover', takeover)).status).toBe(200);
    await stopAllTakeovers();
    expect((await saved()).status).toBe('rejected');
    expect((await live(id, 'POST', 'takeover', takeover)).status).toBe(200);
    await live(id, 'DELETE', 'takeover');
    expect((await saved()).status).toBe('unknown');
  } finally {
    if (key === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = key;
    await sql`delete from agent_configurations where agent_id = ${id}`;
  }
}, 60_000);

test('a read-only added site is browsed but never written to', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'read');
  const session = await open(agentId, 'example.com', 'task');
  try {
    received.length = 0;
    await session.goto('https://example.com/');
    expect(session.canWrite).toBe(false);
    await session.click(await control(session, 'Upvote'));
    await session.click(await control(session, 'Track'));
    await session.settle();
    expect(await pagePost(session, '/vote')).toBe('blocked');
    // Typing is free, because nothing typed can be posted; passwords stay with the log-in.
    await session.typeText(await control(session, 'Reply text'), 'hi');
    await expect(session.press('Enter')).rejects.toThrow('blocked here');
    await expect(session.typeText(await control(session, 'Password'), 'hi')).rejects.toBeInstanceOf(
      BrowserSessionError,
    );
    expect(writes('/comment')).toEqual([]);
    expect(writes('/vote')).toEqual([]);
    expect(writes('/collect')).toEqual([]);
    expect(received.some(({ host, path }) => host === 'example.com' && path === '/')).toBe(true);
  } finally {
    await session.close();
  }
});

test('full control writes on its own site and stops at the hourly limit', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'full', 2);
  const session = await open(agentId, 'example.com', 'task');
  try {
    received.length = 0;
    await session.goto('https://example.com/');
    expect(session.canWrite).toBe(true);
    await session.typeText(await control(session, 'Comment'), 'Thanks for this.');
    await expect(
      session.typeText(await control(session, 'Password'), 'not a password'),
    ).rejects.toBeInstanceOf(BrowserSessionError);
    await session.click(await control(session, 'Upvote'));
    await session.settle();
    expect(writes('/vote')).toHaveLength(1);
    expect(session.takeWrites()).toBe(1);
    await session.record('click', { writes: 1 });
    // A change the page sends on its own counts too: Orbit cannot tell whose it is.
    expect(await pagePost(session, '/events')).toBe('sent');
    expect(session.takeWrites()).toBe(1);
    await session.record('observe', { writes: 1 });
    // Two changes in the last hour: the next one is refused, and the agent is told why.
    await expect(session.click(await control(session, 'Upvote'))).rejects.toThrow(
      'made 2 changes on example.com in the last hour',
    );
    expect(writes('/vote')).toHaveLength(1);
  } finally {
    await session.close();
  }
  // Each step that changed the site is one outbound action and one line in the policy log.
  const [usage] = await sql`select outbound_actions from usage_counters
    where agent_id = ${agentId} and period = 'day'`;
  expect(usage?.outbound_actions).toBe(2);
  const log = await sql`select decision, reasons from policy_decisions
    where agent_id = ${agentId} and action_type = 'browser.write' order by created_at`;
  expect(log.map(({ decision, reasons }) => [decision, reasons[0]])).toEqual([
    ['allow', 'Full control on example.com: click sent 1 change.'],
    ['allow', 'Full control on example.com: observe sent 1 change.'],
  ]);
});

test('full control stops at the outbound budget and counts what the page sent before closing', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'full');
  await sql`update agents set budgets = budgets || '{"dailyOutboundActions":1}'::jsonb
    where id = ${agentId}`;
  const first = await open(agentId, 'example.com', 'task');
  await first.goto('https://example.com/');
  expect(await pagePost(first, '/events')).toBe('sent');
  // Closed before any step recorded it.
  await first.close();
  const [step] = await sql`select detail from browser_steps
    where agent_id = ${agentId} and action = 'close'`;
  expect(step?.detail).toEqual({ writes: 1 });
  const second = await open(agentId, 'example.com', 'task');
  try {
    received.length = 0;
    await second.goto('https://example.com/');
    await expect(second.click(await control(second, 'Upvote'))).rejects.toThrow(
      'used its outbound action budget',
    );
    expect(writes('/vote')).toEqual([]);
  } finally {
    await second.close();
  }
});

test('full control only reads while outbound actions are paused or the run may not write', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'full');
  const playground = await open(agentId, 'example.com', 'task', undefined, false);
  try {
    received.length = 0;
    await playground.goto('https://example.com/');
    expect(playground.canWrite).toBe(false);
    await playground.click(await control(playground, 'Upvote'));
    await playground.settle();
    expect(writes('/vote')).toEqual([]);
  } finally {
    await playground.close();
  }
  const session = await open(agentId, 'example.com', 'task');
  try {
    await session.goto('https://example.com/');
    await sql`update controls set paused = true where id = 1`;
    await expect(session.click(await control(session, 'Upvote'))).rejects.toThrow(
      'Outbound actions are paused',
    );
    await sql`update controls set paused = false where id = 1`;
    await sql`update agents set lifecycle = 'shadow' where id = ${agentId}`;
    await expect(session.click(await control(session, 'Upvote'))).rejects.toThrow('not live');
    expect(writes('/vote')).toEqual([]);
  } finally {
    await sql`update controls set paused = false where id = 1`;
    await session.close();
  }
});

for (const mode of ['read', 'ask', 'full'] as const)
  test(`WebSockets follow the write rules of a site set to ${mode}`, async () => {
    const agentId = await agent();
    await addedSite(agentId, 'example.com', mode);
    const session = await open(agentId, 'example.com', 'task');
    try {
      socketMessages.length = 0;
      socketAlive.clear();
      received.length = 0;
      await session.goto('https://example.com/chat');
      await session.click(await control(session, 'Send'));
      await session.page.evaluate('workers()');
      const all = ['blob', 'blob-module', 'imported', 'module', 'worker'];
      for (let wait = 0; wait < 50 && socketAlive.size < all.length; wait++) await Bun.sleep(100);
      await Bun.sleep(500);
      // Workers run and load data as before, from the address the page gave, but have no sockets.
      // Shared workers and workers of workers are left out: routing misses what they send.
      expect([...socketAlive].sort()).toEqual(all);
      expect(received.some(({ path }) => path === '/module.js?v=1')).toBe(true);
      const sent = socketMessages.filter((message) => message !== 'ping').sort();
      expect(sent).toEqual(mode === 'full' ? ['click', 'frame'] : []);
      // Keeping a connection open is not a change. What workers post counts with the rest.
      const posted = writes('/vote').length;
      expect(posted > 0).toBe(mode === 'full');
      expect(session.takeWrites()).toBe(sent.length + posted);
      if (mode !== 'full') return;
      for (let left = 10 - sent.length - posted + 2; left > 0; left--)
        await session.page.evaluate('chat()');
      await Bun.sleep(700);
      const messages = socketMessages.filter((message) => message !== 'ping').length;
      expect(messages + posted).toBe(10);
    } finally {
      await session.close();
    }
  }, 30_000);

test('the open web and an approved action have no WebSockets, and a pause stops them', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.org', 'full');
  const web = await open(agentId, 'web', 'task');
  try {
    socketMessages.length = 0;
    await web.goto('https://example.com/chat');
    await web.page.evaluate('chat()');
    await Bun.sleep(300);
  } finally {
    await web.close();
  }
  const asking = await agent();
  await addedSite(asking, 'example.com', 'ask');
  const submit = await open(asking, 'example.com', 'submit');
  try {
    await submit.goto('https://example.com/chat');
    await submit.page.evaluate('chat()');
    await Bun.sleep(300);
  } finally {
    await submit.close();
  }
  expect(socketMessages).toEqual([]);
  const writing = await agent();
  await addedSite(writing, 'example.com', 'full');
  const session = await open(writing, 'example.com', 'task');
  try {
    await session.goto('https://example.com/');
    await session.page.evaluate(`new Promise((done) => {
      window.socket = new WebSocket('wss://example.com/socket');
      socket.onopen = () => { socket.send('before'); done(); };
    })`);
    await Bun.sleep(300);
    await sql`update agents set lifecycle = 'paused' where id = ${writing}`;
    await session.page.evaluate(`socket.send('after')`).catch(() => undefined);
    await Bun.sleep(300);
    expect(socketMessages).toEqual(['before']);
  } finally {
    await session.close();
  }
}, 30_000);

test('a socket that closes after sending still delivers, and workers keep their charset', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'full');
  const session = await open(agentId, 'example.com', 'task');
  try {
    socketMessages.length = 0;
    socketAlive.clear();
    await session.goto('https://example.com/');
    await session.page.evaluate(`new Promise((done) => {
      const socket = new WebSocket('wss://example.com/socket');
      socket.onopen = () => { socket.send('one');
        socket.send('[null,"5","phoenix","heartbeat",{}]'); socket.send('two'); socket.close(); };
      socket.onclose = done;
    })`);
    expect(session.takeWrites()).toBe(2);
    await session.page.evaluate(`{
      new Worker('/latin.js');
      new Worker('/moved.js');
      const frame = document.body.appendChild(document.createElement('iframe'));
      frame.contentWindow.eval("new Worker('https://example.com/worker.js')");
      if (frame.contentWindow.SharedWorker) throw new Error('A frame has shared workers.');
    }`);
    await Bun.sleep(1000);
    expect(socketMessages).toEqual(['one', '[null,"5","phoenix","heartbeat",{}]', 'two']);
    // The script is read in its own charset. One that moved is refused, as it would lose the guard.
    expect([...socketAlive].sort()).toEqual(['233', 'worker']);
  } finally {
    await session.close();
  }
}, 30_000);

test('log-in on an added site and an administrator’s takeover keep their WebSockets', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'read');
  for (const purpose of ['login', 'takeover'] as const) {
    const session = await open(agentId, 'example.com', purpose);
    try {
      socketMessages.length = 0;
      await session.goto('https://example.com/');
      await session.page.evaluate(`(() => {
        const socket = new WebSocket('wss://example.com/socket');
        socket.onopen = () => socket.send('${purpose}');
      })()`);
      await Bun.sleep(300);
      expect(socketMessages).toEqual([purpose]);
    } finally {
      await session.close();
    }
  }
}, 30_000);

test('ask first sends exactly one write, for the approved page, when Orbit clicks', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'ask');
  const approved = plan({
    site: 'example.com',
    kind: 'action',
    target: 'https://example.com/',
    summary: 'Upvote the welcome thread.',
  });
  const browsing = await open(agentId, 'example.com', 'task');
  try {
    received.length = 0;
    await browsing.goto('https://example.com/');
    await browsing.click(await control(browsing, 'Upvote'));
    await browsing.settle();
    expect(writes('/vote')).toEqual([]);
  } finally {
    await browsing.close();
  }
  const session = await open(agentId, 'example.com', 'submit', approved);
  try {
    await session.goto('https://example.com/');
    expect(await pagePost(session, '/vote')).toBe('blocked');
    const result = await session.publish(await control(session, 'Upvote'));
    expect(result.sent).toBe(true);
    expect(writes('/vote')).toHaveLength(1);
    // The one write is spent: the page cannot send another.
    expect(await pagePost(session, '/vote')).toBe('blocked');
    expect((await session.publish(await control(session, 'Upvote'))).sent).toBe(false);
    expect(writes('/vote')).toHaveLength(1);
  } finally {
    await session.close();
  }
});

test('a control in an embedded frame never carries out an approved action', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'ask');
  const approved = plan({
    site: 'example.com',
    kind: 'action',
    target: 'https://example.com/sign-in',
    summary: 'Send the code.',
  });
  const session = await open(agentId, 'example.com', 'submit', approved);
  try {
    await session.goto('https://example.com/sign-in');
    expect(await session.publish(await control(session, 'Send code'))).toEqual({
      sent: false,
      error: 'A control in an embedded frame cannot publish.',
    });
  } finally {
    await session.close(false);
  }
}, 30_000);

test('ask first sends only the approved form’s request, and only on the approved page', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'ask');
  const approved = plan({
    site: 'example.com',
    kind: 'action',
    target: 'https://example.com/',
    summary: 'Reply on the welcome thread.',
    text: 'Welcome!',
  });
  const session = await open(agentId, 'example.com', 'submit', approved);
  try {
    received.length = 0;
    // Another page of the site is not the approved one.
    await session.goto('https://example.com/thread/2');
    expect(await session.publish(await control(session, 'Reply'))).toEqual({
      sent: false,
      error: 'The prepared action does not match the approved target.',
    });
    await session.goto('https://example.com/');
    await session.typeApproved(await control(session, 'Reply text'), 'Welcome!');
    // The page's own beacon fires first; only the form's request is the action.
    const result = await session.publish(await control(session, 'Reply'));
    expect(result).toMatchObject({ sent: true, ok: true, body: { comment: 'posted' } });
    expect(writes('/comment')).toHaveLength(1);
    expect(writes('/track')).toEqual([]);
  } finally {
    await session.close();
  }
});

test('the open web is read-only, opens every site signed out and keeps no cookies', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'full');
  await sql`update agents set browser_open_web = true where id = ${agentId}`;
  const forum = await open(agentId, 'example.com', 'task');
  try {
    await forum.goto('https://example.com/');
    // A full-control site may open public pages, but writes nothing and types no secret there.
    await forum.goto('https://example.net/');
    await forum.click(await control(forum, 'Subscribe'));
    await expect(
      forum.typeSecret(await control(forum, 'Email'), 'me', 'username'),
    ).rejects.toBeInstanceOf(BrowserSessionError);
  } finally {
    await forum.close();
  }
  const web = await open(agentId, 'web', 'task');
  try {
    received.length = 0;
    // The open web starts without the agent's sign-ins, so its own sites are public pages too.
    expect(await web.page.context().cookies()).toEqual([]);
    await web.goto('https://example.net/');
    await web.click(await control(web, 'Subscribe'));
    await web.settle();
    expect(await pagePost(web, '/subscribe')).toBe('blocked');
    await expect(
      web.typeSecret(await control(web, 'Email'), 'me', 'username'),
    ).rejects.toBeInstanceOf(BrowserSessionError);
    await web.goto('https://example.com/');
    await web.click(await control(web, 'Upvote'));
    expect(await pagePost(web, '/vote')).toBe('blocked');
    await web.goto('https://x.com/alice/status/100');
    expect(await pagePost(web, '/i/api/graphql/q1/CreateTweet')).toBe('blocked');
    expect(await pagePost(web, '/i/api/graphql/q1/TweetDetail')).toBe('sent');
  } finally {
    await web.close();
  }
  expect(writes('/vote')).toEqual([]);
  expect(writes('/subscribe')).toEqual([]);
  const domains = ((await openBrowserProfile(agentId)).state?.cookies ?? []).map(
    ({ domain }) => domain,
  );
  expect(domains).toContain('example.com');
  expect(domains.some((domain) => domain.includes('example.net'))).toBe(false);
});

test('an added site cannot open or write to the agent’s other sites', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'full');
  await addedSite(agentId, 'example.org', 'full');
  const session = await open(agentId, 'example.com', 'task');
  try {
    received.length = 0;
    await session.goto('https://example.com/');
    await expect(session.goto('https://example.org/')).rejects.toThrow('another of this agent');
    expect(await pagePost(session, 'https://example.org/vote')).toBe('blocked');
    expect(writes('/vote')).toEqual([]);
  } finally {
    await session.close();
  }
});

test('full control does not write on a page of another Orbit agent’s account', async () => {
  const agentId = await agent();
  const otherAgent = await agent();
  await addedSite(agentId, 'example.com', 'full');
  await addedSite(otherAgent, 'example.com', 'read');
  await sql`insert into browser_accounts (agent_id, site, username, handle, encrypted_password)
    values (${otherAgent}, 'example.com', 'other', 'other_agent', 'unused')`;
  const session = await open(agentId, 'example.com', 'task');
  try {
    received.length = 0;
    await session.goto('https://example.com/u/other_agent');
    await session.click(await control(session, 'Upvote'));
    await session.settle();
    expect(writes('/vote')).toEqual([]);
    await session.goto('https://example.com/');
    await session.click(await control(session, 'Upvote'));
    await session.settle();
    expect(writes('/vote')).toHaveLength(1);
  } finally {
    await session.close();
  }
});

test('a subdomain site keeps the sign-in its parent domain sets, and nothing else', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'forum.example.com', 'read');
  const cookie = (name: string, domain: string) => ({
    name,
    value: '1',
    domain,
    path: '/',
    expires: -1,
    httpOnly: true,
    secure: true,
    sameSite: 'Lax' as const,
  });
  await saveBrowserProfile(agentId, {
    cookies: [
      cookie('session', '.example.com'),
      cookie('forum', 'forum.example.com'),
      cookie('other', 'shop.example.org'),
    ],
    origins: [],
  });
  const names = ((await openBrowserProfile(agentId)).state?.cookies ?? []).map(({ name }) => name);
  expect(names.sort()).toEqual(['forum', 'session']);
});

test('ask first publishes a script-driven form on the approved page, extra query or not', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'ask');
  const approved = plan({
    site: 'example.com',
    kind: 'action',
    target: 'https://example.com/js-form',
    summary: 'Reply on the thread.',
    text: 'hi',
  });
  const session = await open(agentId, 'example.com', 'submit', approved);
  try {
    received.length = 0;
    // The site adds a parameter when the reply box opens: still the approved page.
    await session.goto('https://example.com/js-form?reply=1');
    const result = await session.publish(await control(session, 'Reply'));
    expect(result).toMatchObject({ sent: true, ok: true });
    expect(writes('/api/posts')).toHaveLength(1);
  } finally {
    await session.close();
  }
});

test('ask first does not take a click beacon for the action', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'ask');
  const approved = plan({
    site: 'example.com',
    kind: 'action',
    target: 'https://example.com/js-button',
    summary: 'Like the thread.',
  });
  const session = await open(agentId, 'example.com', 'submit', approved);
  try {
    received.length = 0;
    await session.goto('https://example.com/js-button');
    const result = await session.publish(await control(session, 'Like'));
    expect(result).toMatchObject({ sent: true, ok: true });
    expect(writes('/beacon')).toEqual([]);
    expect(writes('/api/like')).toHaveLength(1);
  } finally {
    await session.close();
  }
});

test('ask first counts a form post that redirects as sent', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'ask');
  const approved = plan({
    site: 'example.com',
    kind: 'action',
    target: 'https://example.com/prg',
    summary: 'Reply on the thread.',
    text: 'hi',
  });
  const session = await open(agentId, 'example.com', 'submit', approved);
  try {
    received.length = 0;
    await session.goto('https://example.com/prg');
    await session.typeApproved(await control(session, 'Reply text'), 'hi');
    const result = await session.publish(await control(session, 'Reply'));
    expect(result).toMatchObject({ sent: true, ok: true, status: 303 });
    expect(writes('/prg-post')).toHaveLength(1);
  } finally {
    await session.close();
  }
});

test('full control counts what typing saves, and keeps changes a refused click made', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'full', 2);
  const session = await open(agentId, 'example.com', 'task');
  try {
    received.length = 0;
    await session.goto('https://example.com/autosave');
    await session.typeText(await control(session, 'Draft'), 'Hello');
    expect(writes('/autosave').length).toBeGreaterThan(0);
    expect(session.takeWrites()).toBe(writes('/autosave').length);
    await session.record('type text', { writes: 1 });
    // One change left: the click's first request goes, its second is refused, and the one
    // that went is still counted.
    await expect(session.click(await control(session, 'Double vote'))).rejects.toThrow(
      'in the last hour',
    );
    expect(writes('/vote')).toHaveLength(1);
    expect(session.takeWrites()).toBe(1);
  } finally {
    await session.close();
  }
});

test('full control stops the page writing once a pause or a new write mode is seen', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'full');
  const session = await open(agentId, 'example.com', 'task');
  try {
    await session.goto('https://example.com/');
    await sql`update browser_sites set write_mode = 'read' where agent_id = ${agentId}`;
    received.length = 0;
    await expect(session.click(await control(session, 'Upvote'))).rejects.toThrow(
      'no longer allows this agent to make changes',
    );
    expect(writes('/vote')).toEqual([]);
    // From then on, requests the page sends on its own do not change the site either.
    expect(await pagePost(session, '/events')).toBe('blocked');
  } finally {
    await session.close();
  }
});

test('ask first publishes a form whose script stops it and sends the action itself', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'ask');
  for (const path of ['/react-form', '/stop-form', '/action-form']) {
    const approved = plan({
      site: 'example.com',
      kind: 'action',
      target: `https://example.com${path}`,
      summary: 'Reply on the thread.',
      text: 'hi',
    });
    const session = await open(agentId, 'example.com', 'submit', approved);
    try {
      received.length = 0;
      await session.goto(`https://example.com${path}`);
      const result = await session.publish(await control(session, 'Reply'));
      expect(result).toMatchObject({ sent: true, ok: true });
      expect(received.filter((request) => request.method === 'POST')).toHaveLength(1);
    } finally {
      await session.close();
    }
  }
}, 20_000);

test('ask first takes a native form’s own post, not its script’s tracking post', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'ask');
  const approved = plan({
    site: 'example.com',
    kind: 'action',
    target: 'https://example.com/',
    summary: 'Reply on the thread.',
    text: 'hi',
  });
  const session = await open(agentId, 'example.com', 'submit', approved);
  try {
    received.length = 0;
    await session.goto('https://example.com/');
    const result = await session.publish(await control(session, 'Reply'));
    expect(result).toMatchObject({ sent: true, ok: true });
    expect(writes('/track')).toEqual([]);
    expect(writes('/comment')).toHaveLength(1);
  } finally {
    await session.close();
  }
});

test('ask first does not count a post redirected to log in as sent', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'ask');
  const approved = plan({
    site: 'example.com',
    kind: 'action',
    target: 'https://example.com/expired',
    summary: 'Reply on the thread.',
    text: 'hi',
  });
  const session = await open(agentId, 'example.com', 'submit', approved);
  try {
    await session.goto('https://example.com/expired');
    const result = await session.publish(await control(session, 'Reply'));
    expect(result).toMatchObject({ sent: true, ok: false, status: 302 });
  } finally {
    await session.close();
  }
});

test('a pause stops the page writing at once and then closes the session', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'full');
  const session = await open(agentId, 'example.com', 'task');
  try {
    await session.goto('https://example.com/');
    expect(await pagePost(session, '/seen')).toBe('sent');
    await sql`update controls set paused = true where id = 1`;
    // Checked as the change leaves, with no input from the agent and no wait for a timer.
    expect(await pagePost(session, '/seen')).toBe('blocked');
    await Bun.sleep(4500);
    expect(session.isClosed).toBe(true);
    expect(session.closedReason).toContain('paused or stopped');
    expect(await sql`select 1 from browser_leases where agent_id = ${agentId}`).toHaveLength(0);
  } finally {
    await sql`update controls set paused = false where id = 1`;
    await session.close();
  }
}, 20_000);

test('ask first takes the GraphQL mutation for the action, not the query before it', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'ask');
  const approved = plan({
    site: 'example.com',
    kind: 'action',
    target: 'https://example.com/gql-like',
    summary: 'Like the thread.',
  });
  const session = await open(agentId, 'example.com', 'submit', approved);
  try {
    received.length = 0;
    await session.goto('https://example.com/gql-like');
    const result = await session.publish(await control(session, 'Like'));
    expect(result).toMatchObject({ sent: true, ok: true });
    const sent = writes('/graphql').map(({ body }) => body);
    expect(sent.some((body) => body.includes('query Viewer'))).toBe(true);
    expect(sent.filter((body) => body.includes('mutation Like'))).toHaveLength(1);
  } finally {
    await session.close();
  }
});

test('ask first does not report an action as sent when the click sent two changes', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'ask');
  const approved = plan({
    site: 'example.com',
    kind: 'action',
    target: 'https://example.com/apq-like',
    summary: 'Like the thread.',
  });
  const session = await open(agentId, 'example.com', 'submit', approved);
  try {
    received.length = 0;
    await session.goto('https://example.com/apq-like');
    const result = await session.publish(await control(session, 'Like'));
    expect(result).toMatchObject({ sent: true, ok: false });
    expect(writes('/graphql')).toHaveLength(1);
  } finally {
    await session.close();
  }
});

test('read-only sites and the open web load content with GraphQL queries, and only that', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'read');
  const session = await open(agentId, 'example.com', 'task');
  try {
    await session.goto('https://example.com/gql-thread');
    await session.page.getByText('First post').waitFor({ timeout: 3000 });
    expect(await pagePost(session, '/graphql', JSON.stringify({ query: 'mutation M { a }' }))).toBe(
      'blocked',
    );
    expect(await pagePost(session, '/vote')).toBe('blocked');
  } finally {
    await session.close();
  }
});

test('only a GraphQL endpoint’s queries pass as reads while writes are stopped', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'full');
  const session = await open(agentId, 'example.com', 'task');
  try {
    await session.goto('https://example.com/');
    await sql`update agents set lifecycle = 'shadow' where id = ${agentId}`;
    const ticket = JSON.stringify({ query: 'query regarding refund' });
    expect(await pagePost(session, '/api/tickets', ticket)).toBe('blocked');
    expect(await pagePost(session, '/graphql', JSON.stringify({ query: 'query Q { a }' }))).toBe(
      'sent',
    );
    expect(await pagePost(session, '/graphql', JSON.stringify({ query: 'mutation M { a }' }))).toBe(
      'blocked',
    );
  } finally {
    await session.close();
  }
});

test('full control does not count GraphQL reads, and Escape never fails on the limit', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'full', 1);
  const session = await open(agentId, 'example.com', 'task');
  try {
    received.length = 0;
    await session.goto('https://example.com/graphql');
    await session.typeText(await control(session, 'Search'), 'orbit');
    await session.typeText(await control(session, 'Search'), 'agents');
    expect(writes('/graphql').length).toBeGreaterThan(0);
    expect(session.takeWrites()).toBe(0);
    expect(await pagePost(session, '/events')).toBe('sent');
    // The hour's one change is used: Escape still closes things, and what it sends is dropped.
    await session.press('Escape');
    expect(writes('/telemetry')).toEqual([]);
  } finally {
    await session.close();
  }
});

test('removing a subdomain site’s account keeps the parent domain’s cookies', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'forum.example.com', 'read');
  await sql`insert into browser_accounts (agent_id, site, username, handle, encrypted_password)
    values (${agentId}, 'forum.example.com', 'fixture-forum', 'fixture_forum', 'unused')`;
  const cookie = (name: string, domain: string) => ({
    name,
    value: '1',
    domain,
    path: '/',
    expires: -1,
    httpOnly: true,
    secure: true,
    sameSite: 'Lax' as const,
  });
  await saveBrowserProfile(agentId, {
    cookies: [cookie('session', '.example.com'), cookie('forum', 'forum.example.com')],
    origins: [],
  });
  await removeBrowserAccount(actor, agentId, 'forum.example.com');
  const names = ((await openBrowserProfile(agentId)).state?.cookies ?? []).map(({ name }) => name);
  expect(names).toEqual(['session']);
});

test('a site that refuses the browser is named with its status, on the task and the account', async () => {
  const id = await agent();
  await account(id, 'x');
  await sql`update agents set enabled_tools = '["browser.task"]',
    budgets = ${sql.json({ ...budgetDefaults, dailySpendCents: null, monthlySpendCents: null })}
    where id = ${id}`;
  await sql`insert into agent_configurations (agent_id, version, config, actor)
    select ${id}, 1, config || '{"name":"Refused"}', ${actor} from templates where id = 'sales'`;
  const key = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'test-key';
  const visit = () =>
    performBrowserWork({
      agentId: id,
      site: 'x',
      mode: 'task',
      goal: 'Read the timeline.',
      holder: `test:${randomUUID()}`,
      maxSteps: 1,
      signal: new AbortController().signal,
      requiredTool: 'browser.task',
      // No model is reached: the page fails before the agent is asked anything.
      fetchImpl: Object.assign(() => Promise.resolve(new Response(null, { status: 404 })), {
        preconnect: fetch.preconnect,
      }),
    });
  const saved = async () =>
    (await sql`select status, status_detail from browser_accounts where agent_id = ${id}`)[0];
  try {
    refusals.set('x.com', 503);
    expect(await visit()).toMatchObject({
      status: 'failed',
      summary: 'X had a server error (HTTP 503). Try again later.',
    });
    // A passing fault says nothing about the account.
    expect(await saved()).toMatchObject({ status: 'unknown', status_detail: null });

    refusals.set('x.com', 403);
    const refused = await visit();
    expect(refused.status).toBe('failed');
    expect(refused.summary).toContain('X refused to open the page');
    expect(refused.summary).toContain('HTTP 403');
    expect(await saved()).toMatchObject({ status: 'failed', status_detail: refused.summary });
  } finally {
    refusals.delete('x.com');
    if (key === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = key;
    await sql`delete from agent_configurations where agent_id = ${id}`;
  }
});

test('a page the agent opens itself reports the site’s answer', async () => {
  const id = await agent();
  await addedSite(id, 'example.com', 'read');
  const session = await open(id, 'example.com', 'task');
  try {
    refusals.set('example.com', 403);
    const error = await session.goto('https://example.com/').catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(BrowserPageError);
    expect(error).toMatchObject({ refused: true });
    refusals.delete('example.com');
    await session.goto('https://example.com/');
    expect((await session.observe()).title).toBe('Forum');
  } finally {
    refusals.delete('example.com');
    await session.close(false);
  }
});

test('the early shutdown save neither replaces a newer profile nor waits for a hung page', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.com', 'read');
  const session = await open(agentId, 'example.com', 'task');
  const context = session.page.context();
  const storageState = context.storageState.bind(context);
  const read = Promise.withResolvers<void>();
  const written = Promise.withResolvers<void>();
  try {
    await session.goto('https://example.com/');
    // The early save reads its cookies, and the session then changes them and closes.
    context.storageState = async () => {
      const state = await storageState();
      read.resolve();
      await written.promise;
      return state;
    };
    const early = saveOpenSessions();
    await read.promise;
    context.storageState = storageState;
    await context.addCookies([{ name: 'newer', value: '1', url: 'https://example.com/' }]);
    await session.close();
    written.resolve();
    await early;
    expect((await openBrowserProfile(agentId)).state?.cookies?.map(({ name }) => name)).toContain(
      'newer',
    );
  } finally {
    await session.close(false);
  }
  const hung = await open(agentId, 'example.com', 'task');
  try {
    hung.page.context().storageState = () => new Promise(() => undefined);
    const started = Date.now();
    await saveOpenSessions();
    expect(Date.now() - started).toBeLessThan(8_000);
  } finally {
    await hung.close(false);
  }
}, 30_000);

/** Run `work` while a transaction holds the rows `lock` selects. */
async function holding(
  lock: (tx: postgres.TransactionSql) => Promise<unknown>,
  work: () => Promise<void>,
) {
  await sql.begin(async (tx) => {
    await lock(tx);
    await work();
  });
}

async function until(check: () => boolean | Promise<boolean>, what: string) {
  for (const deadline = Date.now() + 15_000; Date.now() < deadline; await Bun.sleep(50))
    if (await check()) return;
  throw new Error(`Timed out waiting: ${what}.`);
}

/** Every live process below `root`. Chromium leads its own process group, so follow parents. */
function descendants(root: number) {
  const rows = Bun.spawnSync(['ps', '-eo', 'pid=,ppid=,stat='])
    .stdout.toString()
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter(([, , stat]) => !stat.startsWith('Z'));
  const found = [root];
  for (const parent of found)
    found.push(...rows.filter(([, ppid]) => Number(ppid) === parent).map(([pid]) => Number(pid)));
  return found.slice(1);
}

const alive = (pids: number[]) => {
  const result = Bun.spawnSync(['ps', '-o', 'stat=', '-p', pids.join(',')]);
  return result.stdout
    .toString()
    .split('\n')
    .some((stat) => stat.trim() && !stat.trim().startsWith('Z'));
};

const signedIn = async (agentId: string) =>
  !!(await openBrowserProfile(agentId)).state?.cookies?.some(
    ({ name }) => name === 'forum_session',
  );

/** The real worker with two open sessions: one an agent's, one an administrator's takeover. */
async function workerWithSessions(
  run: (worker: {
    process: Bun.Subprocess;
    browser: number[];
    agentId: string;
    takeoverId: string;
  }) => Promise<void>,
) {
  const [agentId, takeoverId] = [await agent(), await agent()];
  await addedSite(agentId, 'example.com', 'read');
  await addedSite(takeoverId, 'example.com', 'read');
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const port = probe.port!;
  await probe.stop(true);
  // The worker must not pick up jobs another suite left in the test database.
  await holding(
    (tx) => tx`select id from jobs for update`,
    async () => {
      const worker = Bun.spawn(
        [
          process.execPath,
          '--no-env-file',
          '--preload',
          './tests/fixtures/worker-browser.ts',
          'apps/worker/src/index.ts',
        ],
        {
          cwd: join(import.meta.dir, '..'),
          env: {
            ...process.env,
            BROWSER_LIVE_PORT: String(port),
            BROWSER_MAX_SESSIONS: '2',
            TEST_BROWSER_PROXY: proxy!.url,
            TEST_BROWSER_AGENT: agentId,
          },
          stdout: 'ignore',
          stderr: 'inherit',
        },
      );
      let browser: number[] = [];
      try {
        const live = `http://127.0.0.1:${port}`;
        await until(
          () =>
            fetch(live).then(
              () => true,
              () => worker.exitCode !== null,
            ),
          'the worker listens',
        );
        const target = { agentId: takeoverId, method: 'POST', path: 'takeover' };
        const started = await fetch(`${live}/agents/${takeoverId}/takeover`, {
          method: 'POST',
          headers: { 'x-orbit-live-token': browserLiveToken(target) },
          body: JSON.stringify({ site: 'example.com', admin: actor }),
        });
        expect(started.status).toBe(200);
        browser = descendants(worker.pid);
        expect(browser.length).toBeGreaterThan(0);
        if (process.platform === 'linux' && !process.env.DISPLAY)
          expect(
            Bun.spawnSync(['ps', '-o', 'comm=', '-p', browser.join(',')]).stdout.toString(),
          ).toContain('Xvfb');
        // Nothing is saved while the sessions are open, so what the test finds came from shutdown.
        expect([await signedIn(agentId), await signedIn(takeoverId)]).toEqual([false, false]);
        await run({ process: worker, browser, agentId, takeoverId });
        await until(() => !alive(browser), 'Chromium and Xvfb exit with the worker');
      } finally {
        worker.kill('SIGKILL');
        await worker.exited;
      }
    },
  );
}

test.each(['SIGTERM', 'SIGINT', 'SIGHUP'] as const)(
  'a worker stopped by %s saves its open browser sessions',
  async (signal) => {
    await workerWithSessions(async ({ process: worker, agentId, takeoverId }) => {
      worker.kill(signal);
      await until(() => worker.exitCode !== null, 'the worker exits');
      expect(worker.exitCode).toBe(0);
      expect(await signedIn(takeoverId)).toBe(true);
      expect(await signedIn(agentId)).toBe(true);
    });
  },
  60_000,
);

test.each(['SIGTERM', 'SIGKILL'] as const)(
  'a drain cut short by %s keeps the saved sessions and leaves no browser process',
  async (signal) => {
    await workerWithSessions(async ({ process: worker, agentId, takeoverId }) => {
      // Closing the takeover cannot finish while its lease row is locked, so the drain hangs.
      await holding(
        (tx) => tx`select agent_id from browser_leases where agent_id = ${takeoverId} for update`,
        async () => {
          worker.kill('SIGTERM');
          await until(() => signedIn(agentId), 'the agent’s session is saved during the drain');
          await until(() => signedIn(takeoverId), 'the takeover is saved during the drain');
          expect(worker.exitCode).toBe(null);
          worker.kill(signal);
          await worker.exited;
        },
      );
    });
  },
  60_000,
);

test('browsing reads long pages, follows new tabs and back, and uses fields and lists', async () => {
  const agentId = await agent();
  await addedSite(agentId, 'example.org', 'read');
  await sql`update agents set browser_open_web = false where id = ${agentId}`;
  const session = await open(agentId, 'example.org', 'task');
  try {
    await session.goto('https://example.org/long');
    const long = await session.observe();
    expect(long.text).not.toContain('The end.');
    expect(long.textLength).toBeGreaterThan(long.text.length);
    expect((await session.readText(long.textLength! - 100)).text).toContain('The end.');

    await session.goto('https://example.org/links');
    expect((await session.observe()).elements[0]).toMatchObject({ href: '/details' });
    for (const label of ['Details', 'Pop up']) {
      await session.click(await control(session, label));
      expect((await session.observe()).title).toBe('Details');
      await session.back();
      expect((await session.observe()).title).toBe('Links');
    }
    // A new tab is bound to the agent's sites like the first.
    await expect(session.click(await control(session, 'Elsewhere'))).rejects.toThrow('iana.org');
    expect((await session.observe()).title).toBe('Links');
    expect(received.some(({ host }) => host === 'iana.org')).toBe(false);

    await session.goto('https://example.org/filter');
    const list = await control(session, 'Sort by, set to "Newest", options: Newest | Cheapest');
    await expect(session.choose(list, 'Best')).rejects.toThrow('no such option');
    await session.choose(list, 'Cheapest');
    expect((await session.observe()).title).toBe('Cheapest');
    await session.typeText(await control(session, 'City'), 'Oslo');
    await session.press('Enter');
    expect((await session.observe()).title).toBe('Results');
  } finally {
    await session.close(false);
  }
}, 60_000);
