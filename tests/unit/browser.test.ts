import { afterAll, beforeAll, expect, test } from 'bun:test';

import {
  addedSiteRules,
  builtInSiteRules,
  isPublishControl,
  isPublishRequest,
  normalizeHandle,
  onSiteDomain,
} from '@/lib/browser/sites';
import {
  approvedTextPart,
  browserSubmitKey,
  type BrowserSubmitPlan,
  planBrowserSubmit,
} from '@/lib/browser/submit';
import { addressUrl, takeoverInputSchema } from '@/lib/browser/takeover';
import { parseTotpSecret, totpCode } from '@/lib/browser/totp';
import { describeObservation, looksLoggedIn, withoutStalePages } from '@/lib/runtime/browser/agent';
import { extractLoginCode } from '@/lib/runtime/browser/codes';
import { browserLiveToken, verifyBrowserLiveToken } from '@/lib/runtime/browser/live-token';
import { browserRequestAllowed } from '@/lib/runtime/browser/session';
import { publishedId } from '@/lib/runtime/browser/submit';
import { cursorKeyword } from '@/lib/runtime/browser/view';
import { type ModelProfiles, resolveModelProfile } from '@/lib/runtime/model-profiles';

const originalKey = process.env.ORBIT_ENCRYPTION_KEY;
beforeAll(() => {
  process.env.ORBIT_ENCRYPTION_KEY = 'a'.repeat(64);
});
afterAll(() => {
  if (originalKey) process.env.ORBIT_ENCRYPTION_KEY = originalKey;
  else delete process.env.ORBIT_ENCRYPTION_KEY;
});

function plan(input: Parameters<typeof planBrowserSubmit>[0]) {
  const result = planBrowserSubmit(input);
  if ('error' in result) throw new Error(result.error);
  return result.plan;
}

test('site domains accept only HTTPS pages on registered hosts', () => {
  expect(onSiteDomain('x', 'https://x.com/home')).toBe(true);
  expect(onSiteDomain('x', 'https://mobile.twitter.com/login')).toBe(true);
  expect(onSiteDomain('x', 'http://x.com/home')).toBe(false);
  expect(onSiteDomain('x', 'https://x.com.evil.example/login')).toBe(false);
  expect(onSiteDomain('x', 'https://notx.com/')).toBe(false);
  expect(onSiteDomain('reddit', 'https://www.reddit.com/login/')).toBe(true);
  expect(onSiteDomain('reddit', 'https://x.com/')).toBe(false);
});

test('publish requests and controls are recognised', () => {
  expect(isPublishRequest('x', 'https://x.com/i/api/graphql/abc/CreateTweet', 'POST')).toBe(true);
  expect(isPublishRequest('x', 'https://x.com/i/api/graphql/abc/CreateTweet', 'GET')).toBe(false);
  expect(isPublishRequest('x', 'https://x.com/i/api/graphql/abc/HomeTimeline', 'POST')).toBe(false);
  expect(isPublishRequest('reddit', 'https://www.reddit.com/api/comment', 'POST')).toBe(true);
  expect(isPublishControl('x', 'Post')).toBe(true);
  expect(isPublishControl('x', ' Reply ')).toBe(true);
  expect(isPublishControl('x', 'Home')).toBe(false);
  expect(isPublishControl('reddit', 'Upvote')).toBe(true);
});

test('handles drop the at sign and u/ prefix', () => {
  expect(normalizeHandle(' @Orbit_Demo ')).toBe('orbit_demo');
  expect(normalizeHandle('u/Someone')).toBe('someone');
  expect(normalizeHandle('/user/Someone')).toBe('someone');
});

test('TOTP matches the RFC 6238 SHA-1 vectors', () => {
  // ASCII "12345678901234567890" in base32.
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  expect(totpCode(secret, 59_000)).toBe('287082');
  expect(totpCode(secret, 1_111_111_109_000)).toBe('081804');
  expect(totpCode(secret, 1_234_567_890_000)).toBe('005924');
  expect(totpCode(secret, 20_000_000_000_000)).toBe('353130');
});

test('authenticator secrets accept base32 and otpauth URIs', () => {
  expect(parseTotpSecret('gezd gnbv gy3t qojq')).toBe('GEZDGNBVGY3TQOJQ');
  expect(
    parseTotpSecret('otpauth://totp/X:orbit?secret=GEZDGNBVGY3TQOJQ&issuer=X&digits=6&period=30'),
  ).toBe('GEZDGNBVGY3TQOJQ');
  expect(parseTotpSecret('otpauth://totp/X?secret=GEZDGNBVGY3TQOJQ&algorithm=SHA256')).toBeNull();
  expect(parseTotpSecret('otpauth://hotp/X?secret=GEZDGNBVGY3TQOJQ')).toBeNull();
  expect(parseTotpSecret('short')).toBeNull();
  expect(parseTotpSecret('not base32 at all 1890')).toBeNull();
});

test('login codes are read from site emails', () => {
  expect(extractLoginCode('Your X confirmation code is 7xq3k9pa', '')).toBe('7xq3k9pa');
  expect(extractLoginCode('Reddit', '<p>Your verification code: <b>482913</b></p>')).toBe('482913');
  expect(extractLoginCode('Welcome', 'Use 123456 to continue')).toBe('123456');
  expect(extractLoginCode('Welcome', 'Nothing to see here')).toBeNull();
});

test('X submissions resolve to exact targets', () => {
  const post = plan({ site: 'x', kind: 'post', text: 'Hello' });
  expect(post.url).toBe('https://x.com/compose/post');
  expect(post.targetId).toBeNull();

  const reply = plan({
    site: 'x',
    kind: 'reply',
    target: 'https://twitter.com/Someone/status/123?s=20',
    text: 'Thanks',
  });
  expect(reply).toMatchObject({
    url: 'https://x.com/Someone/status/123',
    targetId: '123',
    threadId: '123',
    handle: 'someone',
  });

  const dm = plan({ site: 'x', kind: 'dm', target: '@Someone', text: 'Hi' });
  expect(dm).toMatchObject({ targetId: 'someone', threadId: 'dm:someone' });

  expect(planBrowserSubmit({ site: 'x', kind: 'post', text: 'x'.repeat(281) })).toHaveProperty(
    'error',
  );
  expect(
    planBrowserSubmit({ site: 'x', kind: 'like', target: 'https://x.com/home' }),
  ).toHaveProperty('error');
  expect(
    planBrowserSubmit({ site: 'x', kind: 'like', target: 'https://x.com/a/status/1', text: 'hi' }),
  ).toHaveProperty('error');
  expect(
    planBrowserSubmit({
      site: 'x',
      kind: 'reply',
      target: 'https://evil.example/a/status/1',
      text: 'hi',
    }),
  ).toHaveProperty('error');
});

test('Reddit submissions resolve posts, comments and communities', () => {
  const comment = plan({
    site: 'reddit',
    kind: 'reply',
    target: 'https://www.reddit.com/r/Orbit/comments/abc123/a_title/def456/',
    text: 'Good point',
  });
  expect(comment).toMatchObject({
    targetId: 't1_def456',
    threadId: 't3_abc123',
    handle: 'r/orbit',
  });

  const like = plan({
    site: 'reddit',
    kind: 'like',
    target: 'https://www.reddit.com/r/orbit/comments/abc123/',
  });
  expect(like.targetId).toBe('t3_abc123');

  const post = plan({
    site: 'reddit',
    kind: 'post',
    target: 'https://www.reddit.com/r/Orbit',
    text: 'Title line\nBody text',
  });
  expect(post).toMatchObject({ url: 'https://www.reddit.com/r/orbit/submit', handle: 'r/orbit' });
  expect(planBrowserSubmit({ site: 'reddit', kind: 'post', text: 'No community' })).toHaveProperty(
    'error',
  );
  expect(
    planBrowserSubmit({
      site: 'reddit',
      kind: 'dm',
      target: 'https://www.reddit.com/r/orbit',
      text: 'hi',
    }),
  ).toHaveProperty('error');
});

test('idempotency keys follow the platform target', () => {
  const agent = '00000000-0000-4000-a000-000000000001';
  const like = plan({ site: 'x', kind: 'like', target: 'https://x.com/a/status/9' });
  expect(browserSubmitKey(agent, like, 'run-1')).toBe(browserSubmitKey(agent, like, 'run-2'));
  const post: BrowserSubmitPlan = plan({ site: 'x', kind: 'post', text: 'Hello' });
  expect(browserSubmitKey(agent, post, 'run-1')).not.toBe(browserSubmitKey(agent, post, 'run-2'));
});

test('approved Reddit text splits into title and body', () => {
  expect(approvedTextPart(' Title \nBody\nmore', 'title')).toBe('Title');
  expect(approvedTextPart(' Title \nBody\nmore', 'body')).toBe('Body\nmore');
  expect(approvedTextPart('All of it', 'all')).toBe('All of it');
});

test('published ids come from the site response', () => {
  expect(
    publishedId({
      data: {
        create_tweet: {
          tweet_results: {
            result: {
              core: { user_results: { result: { legacy: { name: 'Orbit' } } } },
              rest_id: '1789',
            },
          },
        },
      },
    }),
  ).toBe('1789');
  expect(publishedId({ json: { data: { things: [{ data: { name: 't3_abc12' } }] } } })).toBe(
    't3_abc12',
  );
  expect(publishedId({ data: { user: { name: 'Display Name' } } })).toBeNull();
  expect(publishedId('ok')).toBeNull();
});

test('live tokens are per agent, method and path, and expire', () => {
  const now = 1_800_000_000_000;
  const frame = { agentId: 'agent-a', method: 'GET', path: 'frame' };
  const token = browserLiveToken(frame, now);
  expect(verifyBrowserLiveToken({ ...frame, path: 'takeover' }, token, now)).toBe(false);
  expect(verifyBrowserLiveToken({ ...frame, method: 'POST' }, token, now)).toBe(false);
  expect(verifyBrowserLiveToken(frame, token, now + 30_000)).toBe(true);
  expect(verifyBrowserLiveToken({ ...frame, agentId: 'agent-b' }, token, now)).toBe(false);
  expect(verifyBrowserLiveToken(frame, token, now + 61_000)).toBe(false);
  expect(verifyBrowserLiveToken(frame, `${now + 60_000}.forged`, now)).toBe(false);
  expect(verifyBrowserLiveToken(frame, null, now)).toBe(false);
});

test('takeover input is bounded', () => {
  const accepts = (event: unknown) => takeoverInputSchema.safeParse({ events: [event] }).success;
  expect(accepts({ type: 'down', x: 10, y: 20, button: 'left', clicks: 2 })).toBe(true);
  expect(accepts({ type: 'move', x: 1281, y: 20 })).toBe(false);
  expect(accepts({ type: 'key', key: 'Control+Shift+ArrowLeft' })).toBe(true);
  expect(accepts({ type: 'key', key: 'Control+Launch' })).toBe(false);
  expect(accepts({ type: 'wheel', x: 1, y: 1, dx: 0, dy: 9000 })).toBe(false);
  expect(accepts({ type: 'eval', code: '1' })).toBe(false);
});

test('browser pages never reach local files', async () => {
  const signal = new AbortController().signal;
  expect(await browserRequestAllowed('about:blank', signal)).toBe(true);
  expect(await browserRequestAllowed('file:///etc/passwd', signal)).toBe(false);
});

test('the browser model falls back to the main model', () => {
  const profiles = {
    defaults: { main: { modelId: 'example/main' } },
  } as unknown as ModelProfiles;
  expect(resolveModelProfile(profiles, 'browser').modelId).toBe('example/main');
  const own = {
    defaults: { main: { modelId: 'example/main' }, browser: { modelId: 'example/browser' } },
  } as unknown as ModelProfiles;
  expect(resolveModelProfile(own, 'browser').modelId).toBe('example/browser');
});

test('an added site counts as signed in only without a log-in offer, or with the account shown', () => {
  const forum = addedSiteRules({
    domain: 'forum.example.com',
    homeUrl: 'https://forum.example.com/',
    loginUrl: null,
    writeMode: 'read',
    writesPerHour: 10,
  });
  const page = (labels: string[], text = '') => ({
    url: 'https://forum.example.com/',
    title: 'Forum',
    text,
    posts: [],
    challenge: false,
    elements: labels.map((label, index) => ({ ref: index + 1, role: 'link', label })),
  });
  const account = { username: 'scout@example.test', handle: 'orbit_scout' };
  expect(looksLoggedIn(forum, page(['Latest', 'Top']), account)).toBe(true);
  for (const label of ['Log in', 'Login', 'Sign In / Register', 'Log in or sign up'])
    expect(looksLoggedIn(forum, page(['Latest', label]), account)).toBe(false);
  // The account's own name on the page outweighs a stray sign-in link elsewhere.
  expect(looksLoggedIn(forum, page(['orbit_scout', 'Sign in with SSO']), account)).toBe(true);
  expect(
    looksLoggedIn(forum, {
      ...page([]),
      elements: [{ ref: 1, role: 'input:password', label: 'Password' }],
    }),
  ).toBe(false);
  // A two-step log-in shows the account's name above the password field: still signed out.
  expect(
    looksLoggedIn(
      forum,
      {
        ...page([], 'Welcome back, scout@example.test'),
        elements: [{ ref: 1, role: 'input:password', label: 'Password' }],
      },
      account,
    ),
  ).toBe(false);
});

test('an embedded frame never counts as the page’s signed-in account', () => {
  const page = {
    url: 'https://x.com/home',
    title: 'X',
    text: '',
    posts: [],
    challenge: false,
  };
  const marker = { ref: 1, role: 'link', label: 'Profile', testId: 'AppTabBar_Profile_Link' };
  const x = builtInSiteRules('x');
  expect(looksLoggedIn(x, { ...page, elements: [marker] })).toBe(true);
  expect(looksLoggedIn(x, { ...page, elements: [{ ...marker, embedded: true }] })).toBe(false);
  // Nor does a frame's log-in link mean that the page is signed out.
  const link = { ref: 1, role: 'link', label: 'Log in' };
  const forum = addedSiteRules({
    domain: 'forum.example.test',
    homeUrl: 'https://forum.example.test/',
    loginUrl: null,
    writeMode: 'read',
    writesPerHour: 10,
  });
  expect(looksLoggedIn(forum, { ...page, elements: [{ ...link, embedded: true }] })).toBe(true);
  expect(looksLoggedIn(forum, { ...page, elements: [link] })).toBe(false);
});

test('older pages keep an article and each line of its frames once, though ads change', () => {
  const step = (ad: string) => ({
    role: 'tool' as const,
    content: [
      {
        type: 'tool-result' as const,
        toolCallId: 'call',
        toolName: 'observe',
        output: {
          type: 'json' as const,
          value: {
            page: describeObservation({
              url: 'https://example.org/',
              title: 'Article',
              elements: [],
              text: 'The article.',
              embeddedText: `Sponsored\n${ad}`,
              posts: [],
              challenge: false,
            }),
          },
        },
      },
    ],
  });
  const kept = JSON.stringify(withoutStalePages([step('Ad 1'), step('Ad 2'), step('Ad 3')]));
  for (const once of ['The article.', 'Sponsored', 'Ad 1', 'Ad 2', 'Ad 3'])
    expect(kept.split(once)).toHaveLength(2);
});

test('X counts as signed in by its markers, or by its session cookie without a log-in offer', () => {
  const x = builtInSiteRules('x');
  const page = (label: string, hasSession: boolean, testId?: string) => ({
    url: 'https://x.com/home',
    title: 'X',
    text: '',
    posts: [],
    challenge: false,
    hasSession,
    elements: label ? [{ ref: 1, role: 'link', label, testId }] : [],
  });
  expect(looksLoggedIn(x, page('Profile', false, 'AppTabBar_Profile_Link'))).toBe(true);
  expect(looksLoggedIn(x, page('Notifications', true))).toBe(true);
  expect(looksLoggedIn(x, page('Notifications', false))).toBe(false);
  // An expired cookie stays in the browser while X shows a log-in or an empty page.
  for (const label of ['Log in', 'Continue with phone', ''])
    expect(looksLoggedIn(x, page(label, true))).toBe(false);
  // Nor does a step of a log-in, a locked account or a human check.
  for (const path of ['i/flow/login', 'i/jf/onboarding/web?mode=login', 'account/access'])
    expect(looksLoggedIn(x, { ...page('Next', true), url: `https://x.com/${path}` })).toBe(false);
  expect(looksLoggedIn(x, { ...page('Authenticate', true), challenge: true })).toBe(false);
});

test('X’s action labels publish with or without a count', () => {
  for (const label of [
    'Like',
    '53922 Likes. Like',
    '10,799 reposts. Repost',
    '1.2K Replies. Reply',
  ])
    expect(isPublishControl('x', label)).toBe(true);
  for (const label of ['11098827 views. View post analytics', 'Search', '3 Likes'])
    expect(isPublishControl('x', label)).toBe(false);
});

test('a page cannot make the administrator’s browser load a pointer image', () => {
  expect(cursorKeyword('pointer')).toBe('pointer');
  expect(cursorKeyword('url("https://evil.example/a,b.png") 2 2, zoom-in')).toBe('zoom-in');
  for (const value of ['url("https://evil.example/x")', 'red;background:url(//e)', undefined])
    expect(cursorKeyword(value)).toBe('auto');
});

test('the address bar opens URLs and domains, and searches for anything else', () => {
  expect(addressUrl(' https://x.com/home ')).toBe('https://x.com/home');
  expect(addressUrl('reddit.com/r/bun?x=1')).toBe('https://reddit.com/r/bun?x=1');
  for (const text of ['bun 1.5 release', 'localhost:3000', 'file:///etc/a.txt', 'javascript:a.b'])
    expect(addressUrl(text)).toBe(`https://duckduckgo.com/?q=${encodeURIComponent(text)}`);
});
