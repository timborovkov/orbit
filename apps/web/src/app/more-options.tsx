import type { ReactNode } from 'react';

/** The one door to what is rarely needed. */
export function MoreOptions({ children }: { children: ReactNode }) {
  return (
    <details className="more-options">
      <summary>More options</summary>
      <div>{children}</div>
    </details>
  );
}
