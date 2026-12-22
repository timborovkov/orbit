'use client';

import { type ReactNode, useId } from 'react';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

export interface SegmentOption<Value extends string> {
  value: Value;
  label: ReactNode;
  disabled?: boolean;
}

/** One choice out of a few that are all in view, such as Off, Ask me first and By itself. */
export function Segment<Value extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  /** Names the choice for assistive technology. */
  label: string;
  value: Value;
  options: readonly SegmentOption<Value>[];
  onChange: (value: Value) => void;
  disabled?: boolean;
}) {
  const name = useId();
  return (
    <fieldset className="segment" disabled={disabled}>
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <label key={option.value}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            disabled={option.disabled}
            onChange={() => {
              onChange(option.value);
            }}
          />
          {option.label}
        </label>
      ))}
    </fieldset>
  );
}

/** The same shape for a few sibling pages, each with its own address. */
export function SegmentLinks({
  label,
  items,
}: {
  label: string;
  items: readonly { href: string; label: string }[];
}) {
  const pathname = usePathname();
  return (
    <nav className="segment" aria-label={label}>
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          aria-current={item.href === pathname ? 'page' : undefined}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
