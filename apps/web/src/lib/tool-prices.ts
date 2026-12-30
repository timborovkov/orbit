import { type ResearchKeySource, WEB_READ, WEB_SEARCH } from '@/lib/research';
import {
  EMAIL_REPLY_ROUTINE,
  X_DISCOVERY_ROUTINE,
  X_DM_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { followingRoutine } from '@/lib/runtime/x/following/settings';
import { isTregCapability, isTregOperation } from '@/lib/treg';

/** What a provider charges for one use, on top of the AI model. */
export interface ToolPrice {
  label: string;
  detail: string;
  free?: true;
}

/** Copied by hand from the providers' own pages. Change the date with the prices. */
export const pricesCheckedOn = '22 December 2026';
export const priceSources = [
  { name: 'X API prices', href: 'https://docs.x.com/x-api/getting-started/pricing' },
  { name: 'Firecrawl prices', href: 'https://docs.firecrawl.dev/billing' },
  { name: 'Treg’s free calls', href: 'https://treg.to/free' },
] as const;

const free = (detail: string): ToolPrice => ({ label: 'Free', detail, free: true });

const post: ToolPrice = {
  label: '$0.015 a post',
  detail: '$0.20 if the post has a link. A thread is charged for each part.',
};
const reply: ToolPrice = {
  label: '$0.01 a reply',
  detail: 'Each mention or comment it reads costs up to $0.005, plus $0.01 for its author.',
};
const engagement: ToolPrice = {
  label: '$0.015 a reply',
  detail: 'Each post it reads costs $0.005, plus $0.01 for its author.',
};
const directMessage: ToolPrice = {
  label: '$0.015 a message',
  detail: 'Each message it reads costs $0.01.',
};
const timeline: ToolPrice = {
  label: '$0.005 a post read',
  detail: 'Looking up an author costs $0.01.',
};
const email: ToolPrice = {
  label: 'Resend plan',
  detail: 'Each email counts towards your Resend plan.',
};
const treg: ToolPrice = {
  label: 'Treg balance',
  detail: 'Treg sets a price for each lookup and charges your balance.',
};
const tregFreeFirst: ToolPrice = {
  label: 'Free each day, then Treg balance',
  detail: 'About 30 free calls a day for each lookup, shared by everyone on the Treg account.',
};
const anyWeb: ToolPrice = {
  label: 'Treg or Firecrawl',
  detail: 'Treg pays when the agent has a Treg key, with free calls each day. Otherwise Firecrawl.',
};
const ownBrowser = free('Pages take many AI calls, so watch the AI spending limit.');

const toolPrices: Record<string, ToolPrice> = {
  'x.post': post,
  'x.reply': reply,
  'x.engage': engagement,
  'x_dm.reply': directMessage,
  'x.follow': { label: '$0.015 a follow', detail: 'Reading who it follows costs extra.' },
  'x.unfollow': { label: '$0.01 an unfollow', detail: 'Reading who it follows costs extra.' },
  'social.feed': timeline,
  'web.search': {
    label: '2 credits a search',
    detail: 'Firecrawl credits, for every 10 results.',
  },
  'web.read': { label: '1 credit a page', detail: 'Firecrawl credits. PDFs cost 1 for each page.' },
  'web.crawl': { label: '1 credit a page', detail: 'Firecrawl credits, for every page it reads.' },
  'email.send': email,
  'email.introduction': email,
  'browser.task': ownBrowser,
  'browser.submit': ownBrowser,
  'knowledge.search': free('Runs in Orbit.'),
  'people.search': free('Runs in Orbit.'),
  'people.introduce': free('Runs in Orbit. Sending the email counts towards your Resend plan.'),
  'commitments.schedule_follow_up': free('Runs in Orbit.'),
  'commitments.wait_for_reply': free('Runs in Orbit.'),
};

const routinePrices: Record<string, ToolPrice> = {
  [X_PUBLISH_ROUTINE]: post,
  [X_DISCOVERY_ROUTINE]: {
    label: '$0.005 a post read',
    detail: 'Looking up an author costs $0.01, and each reply it sends $0.015.',
  },
  [X_REPLY_ROUTINE]: reply,
  [X_DM_ROUTINE]: directMessage,
  [followingRoutine]: {
    label: '$0.015 a follow',
    detail: 'An unfollow costs $0.01. Reading who it follows costs up to $0.01 an account.',
  },
  [EMAIL_REPLY_ROUTINE]: email,
};

/** Undefined when Orbit does not know what a tool costs. */
export function toolPrice(
  id: string,
  research?: { keySource: ResearchKeySource; treg: boolean },
): ToolPrice | undefined {
  if (id === WEB_SEARCH || id === WEB_READ) {
    if (!research) return anyWeb;
    if (research.treg) return tregFreeFirst;
  }
  if (research?.keySource === 'keyless' && id.startsWith('web.'))
    return free('Runs on your own Firecrawl server.');
  if (isTregOperation(id)) return tregFreeFirst;
  return isTregCapability(id) ? treg : toolPrices[id];
}

export function routinePrice(id: string) {
  return routinePrices[id];
}

const groups: { title: string; note?: string; owns: (id: string) => boolean }[] = [
  {
    title: 'X',
    note: 'You buy X credits in advance. There is no free monthly allowance.',
    owns: (id) => /^(x|x_dm|social)\./.test(id),
  },
  {
    title: 'Web research',
    note: 'Firecrawl’s free plan includes 1,000 credits a month.',
    owns: (id) => id.startsWith('web.'),
  },
  { title: 'Email', owns: (id) => id.startsWith('email.') },
  { title: 'Company and people data', owns: isTregCapability },
  { title: 'Skills', owns: (id) => id.startsWith('skill') },
];

/** Tools under the provider that charges for them. Whatever no provider owns runs in Orbit. */
export function groupTools(ids: string[]) {
  const owner = (id: string) => groups.find((group) => group.owns(id));
  return [...groups, { title: 'In Orbit', note: undefined, owns: undefined }]
    .map(({ title, note, owns }) => ({
      title,
      note,
      tools: ids.filter((id) => owner(id)?.title === (owns && title)),
    }))
    .filter(({ tools }) => tools.length > 0);
}

/** The price when every tool in a group has the same one, so it is said once. */
export function sharedPrice(ids: string[]) {
  const price = toolPrice(ids[0]);
  return ids.every((id) => toolPrice(id)?.label === price?.label) ? price : undefined;
}
