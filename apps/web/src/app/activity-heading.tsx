import type { ReactNode } from 'react';

import Link from 'next/link';

import { agentLinks } from '@/lib/agent-links';

/** The heading of a page that is one step below an agent's Activity. */
export function ActivityHeading({
  agentId,
  title,
  children,
}: {
  agentId: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <header className="page-header">
      <nav className="page-trail" aria-label="Breadcrumb">
        <ol>
          <li>
            <Link href={agentLinks.activity(agentId)}>Activity</Link>
          </li>
        </ol>
      </nav>
      <div className="activity-heading">
        <h2>{title}</h2>
        {children && <p>{children}</p>}
      </div>
    </header>
  );
}
