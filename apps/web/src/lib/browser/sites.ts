/** Sites an agent can use in its own browser, and the rules Orbit applies to each. */
export const browserSiteIds = ['x', 'reddit'] as const;
export type BrowserSiteId = (typeof browserSiteIds)[number];

export const browserSubmitKinds = ['post', 'reply', 'like', 'follow', 'dm'] as const;
export type BrowserSubmitKind = (typeof browserSubmitKinds)[number];

type Limit = { hour: number; day: number };

export interface BrowserSite {
  id: BrowserSiteId;
  label: string;
  /** Registered domains. Secrets are typed only on pages under these. */
  domains: readonly string[];
  home: string;
  login: string;
  /** The cookie the site sets only for a signed-in account, where its pages lack stable markers. */
  sessionCookie?: string;
  /** Email sender domains whose messages may carry this site's log-in codes. */
  codeSenders: readonly string[];
  /** Writes the site makes from the page when it publishes. Only an armed submission sends one. */
  publishRequests: readonly RegExp[];
  /**
   * Requests that only load content although the site sends them as writes. Every other write
   * from a browsing or submission session is blocked, so an endpoint Orbit does not know stays
   * closed.
   */
  readRequests: readonly RegExp[];
  /**
   * Writes to the account, such as profile, settings, blocks or bookmarks, refused even while
   * the agent logs in. Log-in endpoints change often, so the rest is open only during log-in.
   */
  accountWrites: readonly RegExp[];
  /**
   * The only publishing requests each approved kind of action may send: an approved like
   * cannot go out as a repost, a downvote or a reply.
   */
  submitRequests: Record<BrowserSubmitKind, readonly RegExp[]>;
  /** Labels of controls that publish. Browsing sessions refuse to click them. */
  publishControls: RegExp;
  kinds: Record<BrowserSubmitKind, string>;
  /** Conservative defaults so an agent cannot act in bursts. */
  limits: Record<BrowserSubmitKind, Limit>;
  automationLabelHelp: string;
}

export const browserSites: Record<BrowserSiteId, BrowserSite> = {
  x: {
    id: 'x',
    label: 'X',
    domains: ['x.com', 'twitter.com'],
    home: 'https://x.com/home',
    login: 'https://x.com/i/flow/login',
    sessionCookie: 'auth_token',
    codeSenders: ['x.com', 'twitter.com'],
    publishRequests: [
      /\/graphql\/[\w-]+\/(?:CreateTweet|CreateNoteTweet|CreateRetweet|DeleteRetweet|FavoriteTweet|UnfavoriteTweet|DeleteTweet|CreateScheduledTweet|CreateBookmark)\b/,
      /\/1\.1\/friendships\/(?:create|destroy)\b/,
      /\/1\.1\/dm\/new2?\b/,
      /\/1\.1\/blocks\/create\b/,
      /\/1\.1\/mutes\/users\/create\b/,
    ],
    readRequests: [
      /\/graphql\/[\w-]+\/(?:HomeTimeline|HomeLatestTimeline|SearchTimeline|TweetDetail|UserTweets|UserTweetsAndReplies|ListLatestTweetsTimeline)(?:[?#]|$)/,
      /\/1\.1\/guest\/activate\.json\b/,
      /^https:\/\/[\w.]+\/cdn-cgi\//,
    ],
    accountWrites: [
      /\/graphql\//,
      /\/1\.1\/(?:account|friendships|dm|direct_messages|blocks|mutes|lists|saved_searches|statuses|favorites|users)\//,
    ],
    submitRequests: {
      post: [/\/graphql\/[\w-]+\/(?:CreateTweet|CreateNoteTweet)\b/],
      reply: [/\/graphql\/[\w-]+\/(?:CreateTweet|CreateNoteTweet)\b/],
      like: [/\/graphql\/[\w-]+\/FavoriteTweet\b/],
      follow: [/\/1\.1\/friendships\/create\b/],
      dm: [/\/1\.1\/dm\/new2?\b/],
    },
    publishControls:
      /^(?:post|post all|reply|repost|quote|like|follow|send|send message|tweet|block|mute|save|delete|remove|pin|unpin)\b/i,
    kinds: { post: 'Post', reply: 'Reply', like: 'Like', follow: 'Follow', dm: 'Direct message' },
    limits: {
      post: { hour: 2, day: 8 },
      reply: { hour: 6, day: 40 },
      like: { hour: 20, day: 100 },
      follow: { hour: 5, day: 30 },
      dm: { hour: 3, day: 15 },
    },
    automationLabelHelp:
      'Turn on X’s automated account label (Settings › Your account › Account information › Automation) and link it to your managing account.',
  },
  reddit: {
    id: 'reddit',
    label: 'Reddit',
    domains: ['reddit.com'],
    home: 'https://www.reddit.com/',
    login: 'https://www.reddit.com/login/',
    codeSenders: ['reddit.com', 'redditmail.com'],
    publishRequests: [
      /\/api\/(?:comment|vote|submit|subscribe|friend|compose|del|editusertext|block_user|save)\b/,
      /\/svc\/shreddit\/(?:comment|composer|vote|submit|post|subscribe|follow|dm)\b/,
    ],
    readRequests: [/\/svc\/shreddit\/(?:more-comments|token)(?:[/?#]|$)/],
    accountWrites: [
      /\/api\/(?:v1\/me\/|site_admin|update|update_email|update_password|delete_user|setflair|selectflair|report|hide|unhide|unsave|block|unfriend|leavemoderator|leavecontributor)\b/,
      /\/svc\/shreddit\/(?:settings|user-settings|profile|update-profile)\b/,
      /\/\/gql(?:-fed)?\.reddit\.com\//,
    ],
    submitRequests: {
      post: [/\/api\/submit\b/, /\/svc\/shreddit\/(?:submit|post)\b/],
      reply: [/\/api\/comment\b/, /\/svc\/shreddit\/comment\b/],
      like: [/\/api\/vote\b/, /\/svc\/shreddit\/vote\b/],
      follow: [/\/api\/(?:subscribe|friend)\b/, /\/svc\/shreddit\/(?:subscribe|follow)\b/],
      dm: [/\/api\/compose\b/, /\/svc\/shreddit\/dm\b/],
    },
    publishControls:
      /^(?:post|comment|reply|upvote|downvote|join|follow|send|send message|submit|save|block|delete|remove)\b/i,
    kinds: {
      post: 'Post',
      reply: 'Comment',
      like: 'Upvote',
      follow: 'Join or follow',
      dm: 'Chat message',
    },
    limits: {
      post: { hour: 1, day: 4 },
      reply: { hour: 5, day: 30 },
      like: { hour: 20, day: 100 },
      follow: { hour: 3, day: 15 },
      dm: { hour: 2, day: 10 },
    },
    automationLabelHelp:
      'Say in the account’s profile that it is an automated account run for its owner, and follow each community’s rules on bots.',
  },
};

export function isBrowserSite(value: unknown): value is BrowserSiteId {
  return typeof value === 'string' && (browserSiteIds as readonly string[]).includes(value);
}

function hostOf(value: string | URL) {
  const url = typeof value === 'string' ? URL.parse(value) : value;
  if (!url || url.protocol !== 'https:') return null;
  return url.hostname.toLowerCase().replace(/\.$/, '');
}

/** True only for HTTPS pages on one of the site's registered domains. */
export function onSiteDomain(site: BrowserSiteId, value: string | URL) {
  const host = hostOf(value);
  if (!host) return false;
  return browserSites[site].domains.some(
    (domain) => host === domain || host.endsWith('.' + domain),
  );
}

export function isPublishRequest(site: BrowserSiteId, url: string, method: string) {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  return browserSites[site].publishRequests.some((pattern) => pattern.test(url));
}

/** A request that loads content, whatever its method. */
export function isReadRequest(site: BrowserSiteId, url: string, method: string) {
  return (
    !isWriteMethod(method) || browserSites[site].readRequests.some((pattern) => pattern.test(url))
  );
}

/** A write to the account itself: blocked for agents even while they log in. */
export function isAccountWrite(site: BrowserSiteId, url: string, method: string) {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  return browserSites[site].accountWrites.some((pattern) => pattern.test(url));
}

export function isPublishControl(site: BrowserSiteId, label: string) {
  // X puts a post's count before the action, as in "53922 Likes. Like".
  const action = label.trim().replace(/^[\d.,]+[KMB]? \w+\. /i, '');
  return browserSites[site].publishControls.test(action);
}

/** A handle as the site shows it, without the leading at sign or the u/ prefix. */
export function normalizeHandle(value: string) {
  return value
    .trim()
    .replace(/^@/, '')
    .replace(/^\/?u(?:ser)?\//i, '')
    .toLowerCase();
}

/** The key of any site an agent's browser can use: a built-in id, an added domain, or the web. */
export type BrowserSiteKey = string;
export const OPEN_WEB = 'web';
export const browserWriteModes = ['read', 'ask', 'full'] as const;
export type BrowserWriteMode = (typeof browserWriteModes)[number];

/**
 * What a session may do on one site. Built-in sites publish only through declared actions with
 * exact checks; an added site follows its write mode; the open web never writes.
 */
export interface BrowserSiteRules {
  key: BrowserSiteKey;
  label: string;
  /** Empty for the open web, whose pages are any public site. */
  domains: readonly string[];
  home: string | null;
  login: string | null;
  codeSenders: readonly string[];
  builtIn: BrowserSite | null;
  writeMode: BrowserWriteMode | null;
  writesPerHour: number;
}

export function builtInSiteRules(id: BrowserSiteId): BrowserSiteRules {
  const site = browserSites[id];
  return {
    key: id,
    label: site.label,
    domains: site.domains,
    home: site.home,
    login: site.login,
    codeSenders: site.codeSenders,
    builtIn: site,
    writeMode: null,
    writesPerHour: 0,
  };
}

export function addedSiteRules(site: {
  domain: string;
  homeUrl: string;
  loginUrl: string | null;
  writeMode: BrowserWriteMode;
  writesPerHour: number;
}): BrowserSiteRules {
  return {
    key: site.domain,
    label: site.domain,
    domains: [site.domain],
    home: site.homeUrl,
    login: site.loginUrl,
    codeSenders: [site.domain],
    builtIn: null,
    writeMode: site.writeMode,
    writesPerHour: site.writesPerHour,
  };
}

export const openWebRules: BrowserSiteRules = {
  key: OPEN_WEB,
  label: 'the open web',
  domains: [],
  home: null,
  login: null,
  codeSenders: [],
  builtIn: null,
  writeMode: 'read',
  writesPerHour: 0,
};

/** True for pages under the rules' domains; any public HTTP(S) page for the open web. */
export function onRulesDomain(rules: BrowserSiteRules, value: string | URL) {
  if (rules.key === OPEN_WEB) {
    const url = typeof value === 'string' ? URL.parse(value) : value;
    return url?.protocol === 'https:' || url?.protocol === 'http:';
  }
  const host = hostOf(value);
  return (
    host !== null && rules.domains.some((domain) => host === domain || host.endsWith('.' + domain))
  );
}

export function isWriteMethod(method: string) {
  return method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
}

const domainShape = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * An administrator's site as its domain: the host of a URL or a bare name, lowercased and
 * without `www.`. Built-in sites keep their own exact rules and cannot be added again.
 */
export function addedSiteDomain(value: string): { domain: string } | { error: string } {
  const trimmed = value.trim().toLowerCase();
  const host = (/^https?:\/\//.test(trimmed) ? URL.parse(trimmed)?.hostname : trimmed.split('/')[0])
    ?.replace(/\.$/, '')
    .replace(/^www\./, '');
  if (!host || host.length > 253 || !domainShape.test(host))
    return { error: 'Enter a site’s domain, such as news.ycombinator.com.' };
  const builtIn = browserSiteIds.find((id) =>
    browserSites[id].domains.some((domain) => host === domain || host.endsWith('.' + domain)),
  );
  if (builtIn) return { error: `${browserSites[builtIn].label} is already a built-in site.` };
  return { domain: host };
}

/** Two sites must not cover the same pages: neither domain may contain the other. */
export function domainsOverlap(a: string, b: string) {
  return a === b || a.endsWith('.' + b) || b.endsWith('.' + a);
}
