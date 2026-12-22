import type { ReactNode } from 'react';

import Link from 'next/link';

/** The title of a page with its one main action. */
export function PageHeading({
  title,
  description,
  trail,
  action,
  level: Heading = 'h1',
}: {
  title: ReactNode;
  /** At most one line, and only when the title does not say it. */
  description?: ReactNode;
  /** The pages above this one, for a page deeper than the navigation shows. */
  trail?: readonly { href: string; label: string }[];
  action?: ReactNode;
  /** A page inside an agent, whose name is the first heading. */
  level?: 'h1' | 'h2';
}) {
  return (
    <header className="page-header">
      {trail && (
        <nav className="page-trail" aria-label="Breadcrumb">
          <ol>
            {trail.map(({ href, label }) => (
              <li key={href}>
                <Link href={href}>{label}</Link>
              </li>
            ))}
          </ol>
        </nav>
      )}
      <div className="page-title">
        <div>
          <Heading>{title}</Heading>
          {description && <p>{description}</p>}
        </div>
        {action && <div className="page-actions">{action}</div>}
      </div>
    </header>
  );
}
