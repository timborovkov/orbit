import { z } from 'zod';

import { tregOperations } from '@/lib/treg';

export const startingTools: Record<string, string> = {
  ...tregOperations,
  'email.send': 'Reply to email',
  'email.introduction': 'Email an agreed introduction',
  'social.feed': 'Scroll the connected social account’s home feed',
  'browser.task': 'Use its own browser on the sites you add',
  'browser.submit': 'Post, reply or act on a site from its own browser, after checks',
  'web.search': 'Web search',
  'web.read': 'Read a web page',
  'web.crawl': 'Crawl a website',
  'knowledge.search': 'Search knowledge',
  'people.search': 'Search Orbit people',
  'people.introduce': 'Propose an introduction',
  'x.follow': 'Propose following an X account',
  'x.unfollow': 'Propose unfollowing an X account',
  'x.post': 'Publish an X post',
  'x.reply': 'Reply on X to people who address it',
  'x.engage': 'Reply on X to people who did not address it',
  'x_dm.reply': 'Reply in a private X DM',
};

const toolIds = z.array(z.string().min(1).max(300)).max(250);
export const toolDefaultsSchema = z.object({ grant: toolIds, remove: toolIds });
export type ToolDefaults = z.infer<typeof toolDefaultsSchema>;
