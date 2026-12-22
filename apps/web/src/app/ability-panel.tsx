'use client';

import type { ReactNode } from 'react';

import { useSearchParams } from 'next/navigation';

import { useHydrated } from '@/app/use-hydrated';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';

/** The open panel is part of the address, so a link can lead to it and Back closes it. */
function show(id: string | undefined) {
  const url = new URL(window.location.href);
  url.hash = '';
  if (id) url.searchParams.set('routine', id);
  else url.searchParams.delete('routine');
  if (id) window.history.pushState(null, '', url);
  else window.history.replaceState(null, '', url);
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
  const open = useSearchParams().get('routine') === id;
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        show(next ? id : undefined);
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
