'use client';

import {
  type FormEvent,
  type ReactElement,
  type ReactNode,
  useRef,
  useState,
  useTransition,
} from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet';
import { useToast } from '@/components/ui/toast';
import { type FormValues, withChanges } from '@/lib/form-values';

/** What a form holds now, to tell whether anything was changed. */
function held(form: HTMLFormElement) {
  return JSON.stringify(
    [...new FormData(form)].map(([name, value]) => [
      name,
      typeof value === 'string' ? value : `${value.name}:${value.size}`,
    ]),
  );
}

export interface EditPanelProps {
  title: string;
  /** One line, only when the title does not say it. */
  description?: ReactNode;
  /** The controls. They exist only while the panel is open. */
  children: ReactNode;
  action: (form: FormData) => Promise<{ error?: string; message?: string; notice?: string }>;
  /**
   * For an action that saves more than this panel shows: everything as it is saved now, and the
   * names this panel replaces. An unticked box sends nothing, so `owns` names every field.
   */
  values?: FormValues;
  owns?: readonly string[];
  /** Wide suits writing and lists. */
  size?: 'default' | 'wide';
  saveLabel?: string;
  /** A quiet action at the start of the footer, such as Remove. */
  aside?: ReactNode;
  /** Opens the panel. Leave it out and pass `open` where a menu or a link opens it. */
  trigger?: ReactElement;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * Changes one thing. It keeps what was written when saving fails, asks before throwing changes
 * away, and closes together with the page showing the new value.
 */
export function EditPanel({
  title,
  description,
  children,
  action,
  values,
  owns = [],
  size,
  saveLabel = 'Save',
  aside,
  trigger,
  open: controlled,
  onOpenChange,
}: EditPanelProps) {
  const [opened, setOpened] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const form = useRef<HTMLFormElement>(null);
  const initial = useRef('');
  const { toast } = useToast();
  const open = controlled ?? opened;

  function change(next: boolean) {
    setOpened(next);
    onOpenChange?.(next);
    setError(undefined);
    setDiscarding(false);
  }

  function request(next: boolean) {
    if (pending) return;
    if (!next && form.current && held(form.current) !== initial.current) setDiscarding(true);
    else change(next);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // A form inside this one, such as a dialog of its own, bubbles through React.
    if (event.target !== event.currentTarget || pending) return;
    const entered = new FormData(event.currentTarget);
    startTransition(async () => {
      setError(undefined);
      try {
        const result = await action(values ? withChanges(values, owns, entered) : entered);
        if (result.error) {
          setError(result.error);
          return;
        }
        // Closing with the refreshed page means reopening never shows the old value.
        startTransition(() => {
          change(false);
        });
        toast(result.notice ?? result.message ?? `${title}: saved`);
      } catch {
        setError('Unable to save. Check your connection and try again.');
      }
    });
  }

  return (
    <>
      <Sheet open={open} onOpenChange={request}>
        {trigger && <SheetTrigger asChild>{trigger}</SheetTrigger>}
        <SheetContent
          title={title}
          description={description}
          size={size}
          onOpenAutoFocus={(event) => {
            if (form.current) initial.current = held(form.current);
            // On a touch screen this would cover the panel with the keyboard.
            const first = matchMedia('(pointer: fine)').matches
              ? form.current?.querySelector<HTMLElement>(
                  '.sheet-body :is(input:not([type="hidden"]), textarea, [role="combobox"]):not(:disabled)',
                )
              : null;
            if (!first) return;
            event.preventDefault();
            first.focus();
          }}
        >
          <form
            ref={form}
            className="sheet-form"
            onSubmit={submit}
            onInvalidCapture={(event) => {
              // The browser cannot focus an invalid field inside a closed disclosure.
              const field = event.target instanceof Element ? event.target : null;
              for (
                let details = field?.closest('details');
                details;
                details = details.parentElement?.closest('details')
              )
                details.open = true;
            }}
          >
            <fieldset className="sheet-body" disabled={pending}>
              {children}
            </fieldset>
            <div className="sheet-footer">
              {error && (
                <p role="alert" className="form-error">
                  {error}
                </p>
              )}
              {aside && <div className="sheet-aside">{aside}</div>}
              <Button
                type="button"
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  request(false);
                }}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={pending}>
                {pending ? 'Saving…' : saveLabel}
              </Button>
            </div>
          </form>
        </SheetContent>
      </Sheet>
      <AlertDialog open={discarding} onOpenChange={setDiscarding}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard your changes?</AlertDialogTitle>
            <AlertDialogDescription>What you changed here was not saved.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                change(false);
              }}
            >
              Discard changes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
