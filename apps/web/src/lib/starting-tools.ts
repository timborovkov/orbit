import { tregOperations } from '@/lib/treg';

export const startingTools: Record<string, string> = {
  ...tregOperations,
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
  'commitments.schedule_follow_up': 'Schedule a follow-up',
  'commitments.wait_for_reply': 'Wait for a reply',
  'x.follow': 'Propose following an X account',
  'x.unfollow': 'Propose unfollowing an X account',
  'x.post': 'Publish an X post',
  'x.reply': 'Reply on X to people who address it',
  'x.engage': 'Reply on X to people who did not address it',
  'x_dm.reply': 'Reply in a private X DM',
};
