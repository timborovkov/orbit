'use client';

import * as React from 'react';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';

export type Choice = { value: string; label: string; disabled?: boolean };

// The menu cannot hold an empty value, so "no choice" options travel under this key.
const EMPTY = '__empty__';

/**
 * A choice list in the shared Select. With `name` it submits like a native select, and it
 * tells the surrounding form about edits and follows its resets as a native select would.
 */
export function ChoiceSelect({
  options,
  value,
  defaultValue,
  onValueChange,
  name,
  id,
  disabled,
  placeholder,
  className,
  ...trigger
}: {
  options: Choice[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  name?: string;
  id?: string;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
}) {
  const [draft, setDraft] = React.useState(defaultValue ?? options[0]?.value ?? '');
  const current = value ?? draft;
  const selected = options.find((option) => option.value === current);
  const field = React.useRef<HTMLInputElement>(null);
  const initial = defaultValue ?? options[0]?.value ?? '';
  // Radix restores its first value on form reset and reports it as a change. A reset is
  // not an edit: it must not mark the form dirty or overwrite a controlled value.
  const resetting = React.useRef(false);
  React.useEffect(() => {
    const form = field.current?.form;
    if (!form) return;
    const reset = () => {
      resetting.current = true;
      setDraft(initial);
    };
    const settled = () => {
      resetting.current = false;
    };
    // Capture runs before the listener Radix adds to the form; the document hears the
    // event after every listener on the form has run.
    const page = form.ownerDocument;
    form.addEventListener('reset', reset, { capture: true });
    page.addEventListener('reset', settled);
    return () => {
      form.removeEventListener('reset', reset, { capture: true });
      page.removeEventListener('reset', settled);
    };
  }, [initial]);
  return (
    <>
      <input ref={field} type="hidden" name={name} value={current} readOnly />
      <Select
        disabled={disabled}
        value={selected ? current || EMPTY : ''}
        onValueChange={(next) => {
          if (resetting.current) return;
          const chosen = next === EMPTY ? '' : next;
          setDraft(chosen);
          onValueChange?.(chosen);
          // Forms track unsaved edits through bubbling input events.
          field.current?.dispatchEvent(new Event('input', { bubbles: true }));
        }}
      >
        <SelectTrigger id={id} className={cn('w-full', className)} {...trigger}>
          <SelectValue placeholder={placeholder}>{selected?.label}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value || EMPTY}
              disabled={option.disabled}
              data-value={option.value}
            >
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  );
}
