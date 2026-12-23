'use client';

import { type ReactNode, useRef, useState } from 'react';

import { useSearchParams } from 'next/navigation';

import { useHydrated } from '@/app/use-hydrated';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';

/** The open panel is part of the address, so a link can lead to it and Back closes it. */
function address(id?: string) {
  const url = new URL(window.location.href);
  url.hash = '';
  if (id) url.searchParams.set('routine', id);
  else url.searchParams.delete('routine');
  return url;
}

/** Everything about one ability or account, beside the page. */
export function AbilityPanel({
  id,
  title,
  description,
  trigger,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  /** A single button. */
  trigger: ReactNode;
  children: ReactNode;
}) {
  const params = useSearchParams();
  // Going back can wait for the server after a save. The panel does not.
  const [closedAt, setClosedAt] = useState<typeof params>();
  const open = params.get('routine') === id && closedAt !== params;
  // Closing goes back over the step that opening made, so Back never opens it again.
  const openedHere = useRef(false);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (next) window.history.pushState(null, '', address(id));
        else if (openedHere.current) {
          setClosedAt(params);
          window.history.back();
        } else window.history.replaceState(null, '', address());
        openedHere.current = next;
      }}
    >
      <SheetTrigger asChild>{trigger}</SheetTrigger>
      <SheetContent title={title} description={description} size="wide" data-ability={title}>
        <div className="sheet-body ability-panel">{children}</div>
      </SheetContent>
    </Sheet>
  );
}

/** The account behind a place, opened from its header. */
export function AccountPanel({
  label,
  ...panel
}: {
  id: string;
  label: string;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  const hydrated = useHydrated();
  return (
    <AbilityPanel
      {...panel}
      trigger={
        <Button type="button" size="sm" variant="outline" disabled={!hydrated}>
          {label}
        </Button>
      }
    />
  );
}
