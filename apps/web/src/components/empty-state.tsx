import type { ReactNode } from 'react';

/** A place with nothing in it yet: one sentence and at most one thing to do about it. */
export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon?: ReactNode;
  /** Only where the sentence alone does not say what is missing. */
  title?: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      {icon && (
        <span className="empty-state-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      {title && <h3>{title}</h3>}
      <p>{children}</p>
      {action}
    </div>
  );
}
