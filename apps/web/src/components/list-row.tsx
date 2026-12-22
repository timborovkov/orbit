import type { ComponentProps, ReactNode } from 'react';

import Link from 'next/link';

import { ChevronRight } from 'lucide-react';

/** The rows of a list on one surface. */
export function ListRows({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul className="group-surface list-rows" role="list" aria-label={label}>
      {children}
    </ul>
  );
}

/**
 * One record of a list: its name, one line about it and its state. It opens a page (`href`), a
 * panel (a button, the default) or only stands there with its own `action`, or null for none.
 */
export function ListRow({
  title,
  note,
  state,
  href,
  action,
  ...button
}: {
  title: ReactNode;
  note?: ReactNode;
  state?: ReactNode;
  href?: string;
  action?: ReactNode;
} & Omit<ComponentProps<'button'>, 'title' | 'children' | 'className'>) {
  const content = (
    <>
      <span className="list-row-text">
        <span className="list-row-title">{title}</span>
        {note && <span className="list-row-note">{note}</span>}
      </span>
      {state && <span className="list-row-state">{state}</span>}
    </>
  );
  const chevron = <ChevronRight className="setting-row-chevron" size={16} aria-hidden="true" />;
  if (action !== undefined)
    return (
      <div className="list-row">
        {content}
        {action && <span className="list-row-action">{action}</span>}
      </div>
    );
  if (href)
    return (
      <Link className="list-row" href={href}>
        {content}
        {chevron}
      </Link>
    );
  return (
    <button type="button" className="list-row" {...button}>
      {content}
      {chevron}
    </button>
  );
}
