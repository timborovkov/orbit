import Link from 'next/link';

import { AtSign, Mail, MessageCircle } from 'lucide-react';

import { Moment } from '@/app/moment';
import { agentLinks } from '@/lib/agent-links';
import type { ConversationLine, ConversationState } from '@/lib/server/conversation-queries';
import { plainTextSnippet } from '@/lib/text/plain-snippet';

const channels = {
  email: { icon: Mail, label: 'Email' },
  dm: { icon: MessageCircle, label: 'X message' },
  x: { icon: AtSign, label: 'Reply on X' },
};

const states: Record<ConversationState, { label: string; tone: string }> = {
  waiting: { label: 'Waiting for you', tone: 'attention' },
  unconfirmed: { label: 'Delivery unconfirmed', tone: 'problem' },
  failed: { label: 'Not delivered', tone: 'problem' },
  stopped: { label: 'Asked to stop', tone: 'quiet' },
  sending: { label: 'Sending', tone: 'quiet' },
  answered: { label: 'Answered', tone: 'ok' },
  dropped: { label: 'Not answered', tone: 'quiet' },
  open: { label: 'Not answered', tone: 'quiet' },
};

const address = (agentId: string, { kind, id }: ConversationLine) =>
  kind === 'email'
    ? agentLinks.email(agentId, { thread: id })
    : kind === 'dm'
      ? agentLinks.dms(agentId, { thread: id })
      : agentLinks.xReplies(agentId, { draft: id });

/** Who the agent writes with, the last thing said and whose turn it is. */
export function ConversationList({
  agentId,
  agentName,
  items,
}: {
  agentId: string;
  agentName: string;
  items: ConversationLine[];
}) {
  return (
    <ul className="group-surface conversation-list" role="list" aria-label="Conversations">
      {items.map((item) => {
        const { icon: Icon, label } = channels[item.kind];
        const state = states[item.state];
        return (
          <li key={`${item.kind}-${item.id}`}>
            <Link href={address(agentId, item)} data-state={item.state}>
              <Icon size={16} role="img" aria-label={label} />
              <span className="feed-line">
                <span className="feed-title">
                  {item.who}
                  {item.subject && <span className="muted"> · {item.subject}</span>}
                </span>
                <span className="conversation-last">
                  {item.own && `${agentName}: `}
                  {plainTextSnippet(item.line, 240)}
                </span>
              </span>
              <span className="state-label" data-tone={state.tone}>
                {state.label}
              </span>
              <Moment at={item.at} as="distance" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
