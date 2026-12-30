'use client';

import { useEffect, useRef } from 'react';

import Link from 'next/link';
import { useSelectedLayoutSegment } from 'next/navigation';

import { agentLinks } from '@/lib/agent-links';

/** The pages of an agent. On a phone the row scrolls, with the open page in view. */
export function AgentTabs({
  agentId,
  pendingApprovals,
  hasConversations,
}: {
  agentId: string;
  pendingApprovals: number;
  /** An agent with no inbox and nothing in one has no Conversations page to go to. */
  hasConversations: boolean;
}) {
  const segment = useSelectedLayoutSegment();
  // Memory is part of what the agent knows, which its brief says.
  const open = segment === 'memory' ? 'brief' : (segment ?? 'today');
  const tabs = [
    { id: 'today', label: 'Today', href: agentLinks.today(agentId), count: pendingApprovals },
    { id: 'activity', label: 'Activity', href: agentLinks.activity(agentId) },
    ...(hasConversations || open === 'conversations'
      ? [
          {
            id: 'conversations',
            label: 'Conversations',
            href: agentLinks.conversations(agentId),
          },
        ]
      : []),
    { id: 'brief', label: 'Brief', href: agentLinks.brief(agentId) },
    { id: 'abilities', label: 'Abilities', href: agentLinks.abilities(agentId) },
    { id: 'settings', label: 'Settings', href: agentLinks.settings(agentId) },
  ];
  const row = useRef<HTMLElement>(null);
  useEffect(() => {
    const current = row.current?.querySelector<HTMLElement>('[aria-current]');
    if (!row.current || !current) return;
    row.current.scrollLeft =
      current.offsetLeft - (row.current.clientWidth - current.offsetWidth) / 2;
  }, [open]);
  return (
    <nav ref={row} className="agent-tabs" aria-label="Agent">
      {tabs.map(({ id, label, href, count = 0 }) => (
        <Link key={id} href={href} aria-current={id === open ? 'page' : undefined}>
          {label}
          {count > 0 && (
            <span className="tab-count">
              {count}
              <span className="sr-only"> waiting for you</span>
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}
