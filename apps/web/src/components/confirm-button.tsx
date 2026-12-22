'use client';

import { type ComponentProps, type ReactNode, useState } from 'react';

import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';

/** A button for something that cannot be taken back: it asks first. */
export function ConfirmButton({
  children,
  title,
  description,
  confirmLabel,
  pendingLabel,
  action,
  fields,
  variant = 'ghost',
  ...button
}: {
  children: ReactNode;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  pendingLabel: string;
  action: (form: FormData) => Promise<unknown>;
  /** What the action needs to know. */
  fields: Record<string, string>;
} & Pick<ComponentProps<typeof Button>, 'variant' | 'aria-label'>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant={variant}
        onClick={() => {
          setOpen(true);
        }}
        {...button}
      >
        {children}
      </Button>
      <ConfirmDialog
        open={open}
        title={title}
        description={description}
        confirmLabel={confirmLabel}
        pendingLabel={pendingLabel}
        onConfirm={async () => {
          const form = new FormData();
          for (const [name, value] of Object.entries(fields)) form.set(name, value);
          await action(form);
        }}
        onClose={() => {
          setOpen(false);
        }}
      />
    </>
  );
}
