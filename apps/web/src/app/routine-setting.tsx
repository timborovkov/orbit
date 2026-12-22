'use client';

import { type FormEvent, type ReactNode, useRef, useState, useTransition } from 'react';

import { type FormValues, withChanges } from '@/app/routine-values';
import { useHydrated } from '@/app/use-hydrated';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { useToast } from '@/components/ui/toast';

/** One setting as a line of plain words. Changing it opens only its own controls. */
export function RoutineSetting({
  label,
  value,
  unset = false,
  hint,
  values,
  owns,
  action,
  wide = false,
  children,
}: {
  label: string;
  value: ReactNode;
  /** Nothing was chosen yet, so the value only says what happens instead. */
  unset?: boolean;
  hint?: ReactNode;
  values: FormValues;
  /** The fields this setting replaces. An unticked box sends nothing, so they are named. */
  owns: readonly string[];
  action: (form: FormData) => Promise<{ error?: string; message?: string }>;
  wide?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const edited = useRef(false);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const hydrated = useHydrated();
  const { toast } = useToast();

  function change(next: boolean) {
    setOpen(next);
    edited.current = false;
    setError(undefined);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = withChanges(values, owns, new FormData(event.currentTarget));
    startTransition(async () => {
      setError(undefined);
      try {
        const result = await action(form);
        if (result.error) {
          setError(result.error);
          return;
        }
        // It closes together with the page showing the new value, so reopening never shows the old one.
        startTransition(() => {
          change(false);
        });
        toast(`${label}: saved`);
      } catch {
        setError('Unable to save. Check your connection and try again.');
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger asChild>
        <button type="button" className="setting-row" disabled={!hydrated}>
          <span className="setting-row-label">{label}</span>
          <span className="setting-row-value" data-unset={unset}>
            {value}
          </span>
          <span className="setting-row-change">Change</span>
        </button>
      </DialogTrigger>
      <DialogContent
        className={wide ? 'setting-dialog setting-dialog-wide' : 'setting-dialog'}
        {...(hint ? {} : { 'aria-describedby': undefined })}
        // A stray click must not throw away what was written.
        onInteractOutside={(event) => {
          if (edited.current) event.preventDefault();
        }}
      >
        <DialogTitle>{label}</DialogTitle>
        {hint && <DialogDescription>{hint}</DialogDescription>}
        <form
          onSubmit={submit}
          onInput={() => {
            edited.current = true;
          }}
        >
          <fieldset disabled={pending}>{children}</fieldset>
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          <div className="setting-dialog-footer">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                change(false);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
