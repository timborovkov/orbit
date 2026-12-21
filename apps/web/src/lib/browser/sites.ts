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
  /** Email sender domains whose messages may carry this site's log-in codes. */
  codeSenders: readonly string[];
  /** Writes the site makes from the page when it publishes. Only an armed submission sends one. */
  publishRequests: readonly RegExp[];
  /**
   * Other writes to the account, such as profile, settings, blocks or bookmarks. No agent session
   * sends them; log-in requests stay outside this list.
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
    codeSenders: ['x.com', 'twitter.com'],
    publishRequests: [
      /\/graphql\/[\w-]+\/(?:CreateTweet|CreateNoteTweet|CreateRetweet|DeleteRetweet|FavoriteTweet|UnfavoriteTweet|DeleteTweet|CreateScheduledTweet|CreateBookmark)\b/,
      /\/1\.1\/friendships\/(?:create|destroy)\b/,
      /\/1\.1\/dm\/new2?\b/,
      /\/1\.1\/blocks\/create\b/,
      /\/1\.1\/mutes\/users\/create\b/,
    ],
    // X's GraphQL reads are GET; every other GraphQL request is a mutation.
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

/** A write to the site that is not the approved publication: always blocked for agents. */
export function isAccountWrite(site: BrowserSiteId, url: string, method: string) {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  return browserSites[site].accountWrites.some((pattern) => pattern.test(url));
}

export function isPublishControl(site: BrowserSiteId, label: string) {
  return browserSites[site].publishControls.test(label.trim());
}

/** A handle as the site shows it, without the leading at sign or the u/ prefix. */
export function normalizeHandle(value: string) {
  return value
    .trim()
    .replace(/^@/, '')
    .replace(/^\/?u(?:ser)?\//i, '')
    .toLowerCase();
}
