'use client';

import type { ReactNode } from 'react';

import { SettingRow } from '@/components/setting-row';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';

/** What the reviewed replies suggest as a rule, to accept for one or more agents. */
export function ReplyPreferencesRow({ count, children }: { count: number; children: ReactNode }) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <SettingRow
          label="Learned from your replies"
          value={count === 1 ? '1 suggestion' : `${count} suggestions`}
        />
      </SheetTrigger>
      <SheetContent
        title="Learned from your replies"
        description="Rules your decisions on X replies suggest. Nothing changes until you accept one."
      >
        <div className="sheet-body">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
