import type { Attention } from '@/app/attention-row';
import { agentLinks } from '@/lib/agent-links';

/** Replies the agent wrote and the administrator posts by hand, as one line under Needs you. */
export const repliesToPost = (agentId: string, who: string, count = 0): Attention[] =>
  count > 0
    ? [
        {
          id: `${agentId}-replies`,
          text: `${who} wrote ${count} ${count === 1 ? 'reply' : 'replies'} for you to post on X`,
          action: count === 1 ? 'Read it' : 'Read them',
          href: agentLinks.conversations(agentId),
        },
      ]
    : [];
