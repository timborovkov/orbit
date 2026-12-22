import type { ReactNode } from 'react';

import Link from 'next/link';

/** The title of a page with its one main action. */
export function PageHeading({
  title,
  description,
  trail,
  action,
}: {
  title: ReactNode;
  /** At most one line, and only when the title does not say it. */
  description?: ReactNode;
  /** The pages above this one, for a page deeper than the navigation shows. */
  trail?: readonly { href: string; label: string }[];
  action?: ReactNode;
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
          <h1>{title}</h1>
          {description && <p>{description}</p>}
        </div>
        {action && <div className="page-actions">{action}</div>}
      </div>
    </header>
  );
}
