'use client';

import { useState } from 'react';

import { useAction } from '@/app/use-action';
import { useHydrated } from '@/app/use-hydrated';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

/** A button for a change that takes effect at once, so it first says what will happen. */
export function ConfirmChange({
  trigger,
  title,
  description,
  confirm,
  action,
  fields,
}: {
  trigger: string;
  title: string;
  description: string;
  confirm: string;
  action: (form: FormData) => Promise<{ error?: string; message?: string }>;
  fields: Record<string, string>;
}) {
  const hydrated = useHydrated();
  const [open, setOpen] = useState(false);
  const [pending, run] = useAction();
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) setOpen(next);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button type="button" disabled={!hydrated}>
          {trigger}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button
            type="button"
            disabled={pending}
            onClick={() => {
              run(action, fields, () => {
                setOpen(false);
              });
            }}
          >
            {pending ? 'Changing…' : confirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
