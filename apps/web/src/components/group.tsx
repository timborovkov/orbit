import { type ReactNode, useId } from 'react';

/** Things that belong together: a heading and one surface, whose rows are divided by hairlines. */
export function Group({
  id,
  title,
  description,
  status,
  action,
  children,
}: {
  /** The anchor other pages link to. */
  id?: string;
  title: ReactNode;
  /** At most one line, and only when the title does not say it. */
  description?: ReactNode;
  /** The state of the whole group, beside its title. */
  status?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  const heading = useId();
  return (
    <section
      id={id}
      className="group-section"
      aria-labelledby={heading}
      tabIndex={id ? -1 : undefined}
    >
      <header className="group-header">
        <div className="group-heading">
          <h2 id={heading}>{title}</h2>
          {status && <span className="group-status">{status}</span>}
          {description && <p>{description}</p>}
        </div>
        {action}
      </header>
      <div className="group-surface">{children}</div>
    </section>
  );
}
