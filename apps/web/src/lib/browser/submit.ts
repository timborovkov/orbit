import { z } from 'zod';

import {
  addedSiteDomain,
  type BrowserSiteId,
  type BrowserSiteKey,
  browserSites,
  type BrowserSubmitKind,
  browserSubmitKinds,
  isBrowserSite,
  normalizeHandle,
  onSiteDomain,
} from '@/lib/browser/sites';

/** The action type of a declared browser write. */
export const BROWSER_SUBMIT = 'browser.submit';

export const browserSubmitInput = z.object({
  site: z
    .string()
    .trim()
    .min(1)
    .max(253)
    .describe('x, reddit, or the domain of an added site whose writes ask first.'),
  kind: z
    .enum([...browserSubmitKinds, 'action'])
    .describe('On X and Reddit: post, reply, like, follow or dm. On an added site: action.'),
  target: z
    .string()
    .trim()
    .max(2048)
    .optional()
    .describe(
      'Post URL for a reply or like, profile URL or handle for a follow or message, subreddit URL for a Reddit post. Leave out for an X post. On an added site, the https page where the action is completed, such as the reply form; Orbit completes it only there.',
    ),
  text: z
    .string()
    .trim()
    .max(10_000)
    .optional()
    .describe(
      'Exact text for a post, reply or message. A Reddit post puts its title on the first line. On an added site, the exact text the action enters, if any.',
    ),
  summary: z
    .string()
    .trim()
    .max(300)
    .optional()
    .describe(
      'An added site’s action only: what it does, in one sentence, such as “Comment on the release thread”. The administrator approves this.',
    ),
});
export type BrowserSubmitInput = z.infer<typeof browserSubmitInput>;

export type BrowserSubmitPlan = {
  site: BrowserSiteKey;
  /** `action` is a declared write on an added site whose writes ask first. */
  kind: BrowserSubmitKind | 'action';
  /** The page the submission starts from. */
  url: string;
  /** The platform object acted on: a post, comment, account or community. */
  targetId: string | null;
  /** The conversation an action belongs to, so two agents never meet in one thread. */
  threadId: string | null;
  /** The account or community whose content is acted on, when known from the target. */
  handle: string | null;
  text: string | null;
  /** An added site's action: what the administrator approves. */
  summary?: string;
};

const textLimits: Record<BrowserSiteId, Record<'post' | 'reply' | 'dm', number>> = {
  x: { post: 280, reply: 280, dm: 1000 },
  reddit: { post: 10_000, reply: 10_000, dm: 1000 },
};
const handlePattern = /^[a-z0-9_-]{1,40}$/;

function parsedUrl(site: BrowserSiteId, value: string | undefined) {
  const url = value ? URL.parse(value) : null;
  return url && onSiteDomain(site, url) ? url : null;
}

/** A post or comment on the site, with the conversation it belongs to. */
function postTarget(site: BrowserSiteId, value: string | undefined) {
  const url = parsedUrl(site, value);
  if (!url) return null;
  if (site === 'x') {
    const match = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d{1,25})\/?$/.exec(url.pathname);
    if (!match) return null;
    return {
      url: `https://x.com/${match[1]}/status/${match[2]}`,
      targetId: match[2],
      threadId: match[2],
      handle: match[1].toLowerCase(),
    };
  }
  const match =
    /^\/r\/([A-Za-z0-9_]{2,21})\/comments\/([a-z0-9]{1,12})(?:\/[^/]*)?(?:\/(?:comment\/)?([a-z0-9]{1,12}))?\/?$/.exec(
      url.pathname,
    );
  if (!match) return null;
  return {
    url: `https://www.reddit.com${url.pathname}`,
    targetId: match[3] ? `t1_${match[3]}` : `t3_${match[2]}`,
    threadId: `t3_${match[2]}`,
    handle: `r/${match[1].toLowerCase()}`,
  };
}

function accountTarget(site: BrowserSiteId, value: string | undefined) {
  if (!value) return null;
  const url = parsedUrl(site, value);
  let handle: string;
  if (url) {
    const path = url.pathname.replace(/\/$/, '');
    const reddit = /^\/(?:u|user)\/([A-Za-z0-9_-]{1,40})$/.exec(path);
    const community = /^\/r\/([A-Za-z0-9_]{2,21})$/.exec(path);
    if (site === 'reddit' && community) {
      const name = community[1].toLowerCase();
      return { url: `https://www.reddit.com/r/${name}/`, handle: `r/${name}` };
    }
    const x = /^\/([A-Za-z0-9_]{1,15})$/.exec(path);
    const match = site === 'x' ? x : reddit;
    if (!match) return null;
    handle = match[1];
  } else if (/^https?:/i.test(value)) return null;
  else handle = value;
  const normalized = normalizeHandle(handle);
  if (!handlePattern.test(normalized)) return null;
  return {
    url:
      site === 'x' ? `https://x.com/${normalized}` : `https://www.reddit.com/user/${normalized}/`,
    handle: normalized,
  };
}

function checkText(site: BrowserSiteId, kind: 'post' | 'reply' | 'dm', text: string | undefined) {
  const limit = textLimits[site][kind];
  if (!text) return `A ${browserSites[site].kinds[kind].toLowerCase()} needs its exact text.`;
  if ([...text].length > limit)
    return `${browserSites[site].label} ${browserSites[site].kinds[kind].toLowerCase()} text is limited to ${limit} characters.`;
  return null;
}

/** Turn a model's declared browser action into the exact target Orbit authorizes. */
export function planBrowserSubmit(
  input: BrowserSubmitInput,
): { plan: BrowserSubmitPlan } | { error: string } {
  if (!isBrowserSite(input.site)) return planAddedSiteAction(input);
  const site = input.site;
  const kind = input.kind;
  if (kind === 'action')
    return { error: `On ${browserSites[site].label}, choose post, reply, like, follow or dm.` };
  const label = browserSites[site].label;
  if (kind === 'post') {
    const textError = checkText(site, 'post', input.text);
    if (textError) return { error: textError };
    if (site === 'x') {
      if (input.target) return { error: 'An X post has no target. Use reply for a reply.' };
      return {
        plan: {
          site,
          kind,
          url: 'https://x.com/compose/post',
          targetId: null,
          threadId: null,
          handle: null,
          text: input.text!,
        },
      };
    }
    const community = accountTarget(site, input.target);
    if (!community?.handle.startsWith('r/'))
      return {
        error: 'A Reddit post needs the community URL, such as https://www.reddit.com/r/name.',
      };
    const title = input.text!.split('\n')[0].trim();
    if (!title || title.length > 300)
      return { error: 'Put a Reddit post title of up to 300 characters on the first line.' };
    return {
      plan: {
        site,
        kind,
        url: `${community.url}submit`,
        targetId: null,
        threadId: null,
        handle: community.handle,
        text: input.text!,
      },
    };
  }
  if (kind === 'reply' || kind === 'like') {
    const post = postTarget(site, input.target);
    if (!post) return { error: `Give the URL of a ${label} post or comment.` };
    if (kind === 'reply') {
      const textError = checkText(site, 'reply', input.text);
      if (textError) return { error: textError };
    } else if (input.text) return { error: 'A like carries no text.' };
    return { plan: { site, kind, ...post, text: kind === 'reply' ? input.text! : null } };
  }
  const account = accountTarget(site, input.target);
  if (!account) return { error: `Give a ${label} profile URL or handle.` };
  if (kind === 'dm') {
    if (account.handle.startsWith('r/'))
      return { error: 'Messages go to people, not communities.' };
    const textError = checkText(site, 'dm', input.text);
    if (textError) return { error: textError };
  } else if (input.text) return { error: 'A follow carries no text.' };
  return {
    plan: {
      site,
      kind,
      url: account.url,
      targetId: account.handle,
      threadId: kind === 'dm' ? `dm:${account.handle}` : null,
      handle: account.handle,
      text: kind === 'dm' ? input.text! : null,
    },
  };
}

/**
 * A declared write on an added site. Orbit cannot read what the site's own requests target,
 * so the administrator approves the page, the summary and the exact text.
 */
function planAddedSiteAction(
  input: BrowserSubmitInput,
): { plan: BrowserSubmitPlan } | { error: string } {
  const site = addedSiteDomain(input.site);
  if ('error' in site || site.domain !== input.site.trim().toLowerCase())
    return { error: 'Use x, reddit or an added site’s domain exactly as listed.' };
  if (input.kind !== 'action') return { error: 'On an added site, the kind is action.' };
  const url = input.target ? URL.parse(input.target) : null;
  const host = url?.hostname.toLowerCase();
  if (
    !url ||
    url.protocol !== 'https:' ||
    !host ||
    (host !== site.domain && !host.endsWith('.' + site.domain))
  )
    return { error: `Give the https page on ${site.domain} where the action is completed.` };
  if (!input.summary) return { error: 'Say what the action does in summary.' };
  if (input.text && [...input.text].length > 5000)
    return { error: 'The action’s text is limited to 5000 characters.' };
  url.hash = '';
  return {
    plan: {
      site: site.domain,
      kind: 'action',
      url: url.href,
      targetId: url.href,
      threadId: null,
      handle: null,
      text: input.text || null,
      summary: input.summary,
    },
  };
}

/**
 * Idempotency is keyed by the platform target, not by the path that reached it: a like, follow
 * or reply on the same object is the same action, whichever tool call proposed it.
 */
export function browserSubmitKey(agentId: string, plan: BrowserSubmitPlan, callKey: string) {
  const base = `browser.submit:${plan.site}:${plan.kind}:${agentId}`;
  if (plan.kind === 'post' || plan.kind === 'dm' || plan.kind === 'action')
    return `${base}:${plan.targetId ?? plan.handle ?? 'home'}:${callKey}`;
  return `${base}:${plan.targetId}`;
}

/** The browser model's goal for preparing the approved action. */
export function browserSubmitGoal(plan: BrowserSubmitPlan) {
  if (plan.kind === 'action' || !isBrowserSite(plan.site))
    return `Approved action on ${plan.site}: ${plan.summary ?? ''} It happens on ${plan.url}, and only there. Prepare exactly this action and nothing else. ${plan.text ? 'Insert the approved text with type_approved_text. ' : ''}Then hand over the one control that completes it with ready. If the page does not offer this action, finish with status failed.`;
  const kind = browserSites[plan.site].kinds[plan.kind];
  const steps: Record<BrowserSubmitKind, string> = {
    post:
      plan.site === 'x'
        ? 'Open the composer, insert the approved text, then hand over the Post button.'
        : 'Open the post form for a text post, insert the approved title into the title field and the approved body into the body field, then hand over the Post button.',
    reply:
      'Open the reply composer for this post or comment, insert the approved text, then hand over the Reply or Comment button.',
    like: 'Find the like or upvote control for this exact post or comment and hand it over. If it is already liked, finish with status failed.',
    follow:
      'Find the follow or join control on this page and hand it over. If already following, finish with status failed.',
    dm: 'Open a direct message to this account, insert the approved text, then hand over the Send button. If messaging is closed, finish with status failed.',
  };
  return `${kind} on ${browserSites[plan.site].label}. Start at ${plan.url}. ${steps[plan.kind]}`;
}

/** A Reddit post's title is the approved text's first line; its body is the rest. */
export function approvedTextPart(text: string, part: 'all' | 'title' | 'body') {
  if (part === 'all') return text;
  const [title, ...rest] = text.split('\n');
  return part === 'title' ? title.trim() : rest.join('\n').trim();
}
