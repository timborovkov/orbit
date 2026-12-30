'use client';

import { type ReactNode, useState } from 'react';

import { useSearchParams } from 'next/navigation';

import { useHydrated } from '@/app/use-hydrated';
import { Group } from '@/components/group';
import { Button } from '@/components/ui/button';
import type { AbilityGroup } from '@/lib/agent-links';

/** Where the agent can do things. One that was never set up is a single line until it is wanted. */
export function AbilityPlace({
  id,
  title,
  status,
  action,
  unused,
  setUp,
  panels = [],
  children,
}: {
  id: AbilityGroup;
  title: string;
  /** The account it works from, and whether that is healthy. */
  status?: ReactNode;
  action?: ReactNode;
  /** What it would be for. Given only while nothing here was ever set up. */
  unused?: string;
  /** What starts it, where showing its abilities is not enough. */
  setUp?: ReactNode;
  /** Its panels, which a link may ask for before it is set up. */
  panels?: string[];
  children: ReactNode;
}) {
  const hydrated = useHydrated();
  const [opened, setOpened] = useState(false);
  const requested = useSearchParams().get('routine');
  if (!unused || opened || (requested && panels.includes(requested)))
    return (
      <Group id={id} title={title} status={status} action={action}>
        {children}
      </Group>
    );
  return (
    <section
      id={id}
      className="ability-unused"
      aria-labelledby={`${id}-unused-heading`}
      tabIndex={-1}
    >
      <div>
        <h2 id={`${id}-unused-heading`}>{title}</h2>
        <p>{unused}</p>
      </div>
      {setUp ?? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!hydrated}
          onClick={() => {
            setOpened(true);
            requestAnimationFrame(() => {
              document.getElementById(id)?.focus({ preventScroll: true });
            });
          }}
        >
          Set up<span className="sr-only"> {title}</span>
        </Button>
      )}
    </section>
  );
}
