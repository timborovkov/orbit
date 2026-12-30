import type { ComponentProps, ReactNode } from 'react';

import Link from 'next/link';

import { ChevronRight } from 'lucide-react';

interface RowText {
  label: ReactNode;
  /** What is true now, in words. */
  value?: ReactNode;
  /** Nothing was chosen, so the value only says what happens instead. */
  unset?: boolean;
  /** The value says what is wrong. */
  problem?: boolean;
  icon?: ReactNode;
}

function RowContent({ label, value, unset, problem, icon }: RowText) {
  return (
    <>
      {icon && (
        <span className="setting-row-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="setting-row-text">
        <span className="setting-row-label">{label}</span>
        {value !== undefined && (
          <span
            className="setting-row-value"
            data-unset={unset || undefined}
            data-problem={problem || undefined}
          >
            {value}
          </span>
        )}
      </span>
    </>
  );
}

/**
 * One thing and its state as a line of plain words. It opens a page (`href`), opens a panel
 * (a button, the default) or carries its own switch or segment (`control`).
 */
export function SettingRow({
  label,
  value,
  unset,
  problem,
  icon,
  href,
  control,
  ...button
}: RowText &
  Omit<ComponentProps<'button'>, 'value' | 'children' | 'className'> & {
    href?: string;
    control?: ReactNode;
  }) {
  const content = <RowContent {...{ label, value, unset, problem, icon }} />;
  if (control)
    return (
      <div className="setting-row">
        {content}
        <span className="setting-row-control">{control}</span>
      </div>
    );
  const chevron = <ChevronRight className="setting-row-chevron" size={16} aria-hidden="true" />;
  if (href)
    return (
      <Link className="setting-row" href={href}>
        {content}
        {chevron}
      </Link>
    );
  return (
    <button type="button" className="setting-row" {...button}>
      {content}
      {chevron}
    </button>
  );
}
