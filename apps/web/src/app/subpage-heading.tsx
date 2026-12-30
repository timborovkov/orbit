import type { ReactNode } from 'react';

import Link from 'next/link';

/** The heading of a page that is one step below a tab of an agent. */
export function SubpageHeading({
  parent,
  title,
  action,
  children,
}: {
  parent: { href: string; label: string };
  title: string;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="page-header">
      <nav className="page-trail" aria-label="Breadcrumb">
        <ol>
          <li>
            <Link href={parent.href}>{parent.label}</Link>
          </li>
        </ol>
      </nav>
      <div className="subpage-heading">
        <div>
          <h2>{title}</h2>
          {children && <p>{children}</p>}
        </div>
        {action}
      </div>
    </header>
  );
}
