'use client';

import { type FormEvent, useRef, useState, useTransition } from 'react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { SubmitButton } from '@/components/ui/submit-button';
import { useToast } from '@/components/ui/toast';

export function WorkspaceForm({
  action,
  children,
  label,
  saveState = false,
  configurationDraft = false,
  saveHint,
  preserveValues = saveState,
  disabled = false,
  variant,
  revision,
}: {
  action: (form: FormData) => Promise<{ error?: string; message?: string }>;
  children: React.ReactNode;
  label: string;
  saveState?: boolean;
  configurationDraft?: boolean;
  saveHint?: string;
  preserveValues?: boolean;
  disabled?: boolean;
  variant?: 'default' | 'destructive' | 'outline';
  revision?: string | number;
}) {
  const [draft, setDraft] = useState<{
    revision: string | number;
    children: React.ReactNode;
    saveHint: string | undefined;
  }>();
  const [resetCount, setResetCount] = useState(0);
  const [editedSections, setEditedSections] = useState<string[]>([]);
  const formRef = useRef<HTMLFormElement>(null);
  const [saveStatus, setSaveStatus] = useState('');
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const { toast, dismiss } = useToast();
  const toastId = useRef<number>(null);

  const busy = disabled || pending;
  const visibleDraft =
    draft && draft.revision !== revision ? draft : { revision, children, saveHint };
  const pendingLabel = saveState ? 'Saving…' : 'Working…';

  function markDirty(event: FormEvent<HTMLFormElement>) {
    if (configurationDraft && event.target instanceof Element) {
      const title = event.target.closest<HTMLElement>('[data-config-title]')?.dataset.configTitle;
      if (title)
        setEditedSections((current) => (current.includes(title) ? current : [...current, title]));
    }
    if (revision !== undefined) setDraft((current) => current ?? { revision, children, saveHint });
    setSaveStatus('Unsaved changes');
    if (toastId.current !== null) {
      dismiss(toastId.current);
      toastId.current = null;
    }
  }

  function submit(data: FormData) {
    if (busy) return;
    startTransition(async () => {
      setError(undefined);
      try {
        const result = await action(data);
        if (result.error) {
          setError(result.error);
          toastId.current = toast(result.error, { variant: 'error' });
          return;
        }
        if (!preserveValues) formRef.current?.reset();
        setDraft(undefined);
        setEditedSections([]);
        setSaveStatus('All changes saved');
        toastId.current = toast(result.message ?? 'Saved');
      } catch {
        const message = 'Unable to save. Check your connection and try again.';
        setError(message);
        toastId.current = toast(message, { variant: 'error' });
      }
    });
  }

  return (
    <form
      ref={formRef}
      action={submit}
      onSubmit={(event) => {
        // Native resets also reset Radix controls. Reset only completed entry forms.
        event.preventDefault();
        submit(new FormData(event.currentTarget));
      }}
      onResetCapture={
        preserveValues
          ? (event) => {
              // Radix controls also handle reset and restore their initial selection.
              event.preventDefault();
              event.stopPropagation();
            }
          : undefined
      }
      onInvalidCapture={(event) => {
        // The browser cannot focus an invalid field inside a closed disclosure.
        let details = event.target instanceof Element ? event.target.closest('details') : null;
        while (details) {
          details.open = true;
          details = details.parentElement?.closest('details') ?? null;
        }
      }}
      onInput={markDirty}
      onChange={markDirty}
      className="workspace-form"
    >
      <fieldset
        key={
          configurationDraft
            ? JSON.stringify([visibleDraft.revision, resetCount])
            : visibleDraft.revision
        }
        disabled={busy}
      >
        {visibleDraft.children}
      </fieldset>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      <div className="workspace-form-footer">
        {saveState && (
          <SaveStatus
            saveStatus={saveStatus}
            editedSections={editedSections}
            formRef={formRef}
            saveHint={visibleDraft.saveHint}
          />
        )}
        {configurationDraft && saveStatus === 'Unsaved changes' && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant="ghost" disabled={busy}>
                Discard changes
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent
              onCloseAutoFocus={(event) => {
                if (!formRef.current?.querySelector('[data-slot="alert-dialog-trigger"]')) {
                  event.preventDefault();
                  formRef.current
                    ?.querySelector<HTMLButtonElement>(
                      '.workspace-form-footer button[type="submit"]',
                    )
                    ?.focus();
                }
              }}
            >
              <AlertDialogHeader>
                <AlertDialogTitle>Discard your changes?</AlertDialogTitle>
                <AlertDialogDescription>
                  This puts back what was last saved here.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep editing</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  onClick={() => {
                    if (toastId.current !== null) dismiss(toastId.current);
                    toastId.current = null;
                    setDraft(undefined);
                    setEditedSections([]);
                    setError(undefined);
                    setSaveStatus('Changes discarded');
                    setResetCount((current) => current + 1);
                  }}
                >
                  Discard changes
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
        <SubmitButton
          variant={variant ?? (saveStatus === 'Unsaved changes' ? 'default' : 'outline')}
          disabled={busy}
          pendingLabel={pendingLabel}
        >
          {pending ? pendingLabel : label}
        </SubmitButton>
      </div>
    </form>
  );
}

function SaveStatus({
  saveStatus,
  editedSections,
  formRef,
  saveHint,
}: {
  saveStatus: string;
  editedSections: string[];
  formRef: React.RefObject<HTMLFormElement | null>;
  saveHint?: string;
}) {
  return (
    <div className="save-status" aria-live="polite">
      {saveStatus === 'Unsaved changes' && <strong>{saveStatus}</strong>}
      {editedSections.length > 0 && (
        <div className="draft-section-links" role="group" aria-label="Edited sections">
          <span>Edited sections</span>
          {editedSections.map((title) => (
            <button
              type="button"
              key={title}
              onClick={() => {
                const panel = formRef.current?.querySelector<HTMLElement>(
                  `[data-config-title="${CSS.escape(title)}"]`,
                );
                if (!panel) return;
                formRef.current
                  ?.querySelector<HTMLButtonElement>(
                    `button[aria-controls="${CSS.escape(panel.id)}"]`,
                  )
                  ?.click();
                requestAnimationFrame(() => panel.querySelector('h2')?.focus());
              }}
            >
              {title}
            </button>
          ))}
        </div>
      )}
      {(saveStatus === 'All changes saved' || saveStatus === 'Changes discarded') && (
        <span>{saveStatus}</span>
      )}
      {saveHint && <span>{saveHint}</span>}
    </div>
  );
}
