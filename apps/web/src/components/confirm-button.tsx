'use client';

import { type ComponentProps, type ReactNode, useState } from 'react';

import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';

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
  action: (form: FormData) => Promise<{ error?: string } | void>;
  /** What the action needs to know. */
  fields: Record<string, string>;
} & Pick<ComponentProps<typeof Button>, 'variant' | 'aria-label'>) {
  const [open, setOpen] = useState(false);
  const { toast } = useToast();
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
          try {
            const result = await action(form);
            if (result?.error) toast(result.error, { variant: 'error' });
          } catch {
            toast('That did not work. Check your connection and try again.', { variant: 'error' });
          }
        }}
        onClose={() => {
          setOpen(false);
        }}
      />
    </>
  );
}
