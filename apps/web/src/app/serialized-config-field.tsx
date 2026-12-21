'use client';

import { useEffect, useRef } from 'react';

export function SerializedConfigField({ name, value }: { name: string; value: string }) {
  const input = useRef<HTMLInputElement>(null);
  const previous = useRef(value);
  useEffect(() => {
    if (previous.current !== value) {
      previous.current = value;
      input.current?.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, [value]);
  return <input ref={input} type="hidden" name={name} value={value} />;
}
