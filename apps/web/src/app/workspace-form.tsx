'use client';

import { useRef, useState, useTransition } from 'react';

import { SubmitButton } from '@/components/ui/submit-button';
import { useToast } from '@/components/ui/toast';

export function WorkspaceForm({
  action,
  children,
  label,
  saveState = false,
  saveHint,
  preserveValues = saveState,
  disabled = false,
}: {
  action: (form: FormData) => Promise<{ error?: string; message?: string }>;
  children: React.ReactNode;
  label: string;
  saveState?: boolean;
  saveHint?: string;
  preserveValues?: boolean;
  disabled?: boolean;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [saveStatus, setSaveStatus] = useState('');
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const { toast, dismiss } = useToast();
  const toastId = useRef<number>(null);

  function markDirty() {
    setSaveStatus('Unsaved changes');
    if (toastId.current !== null) {
      dismiss(toastId.current);
      toastId.current = null;
    }
  }

  function submit(data: FormData) {
    if (disabled || pending) return;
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
      onInput={markDirty}
      onChange={markDirty}
      className="workspace-form"
    >
      <fieldset disabled={pending || disabled}>{children}</fieldset>
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      <div className="workspace-form-footer">
        {saveState && (
          <div className="save-status" aria-live="polite">
            {saveStatus === 'Unsaved changes' && <strong>{saveStatus}</strong>}
            {saveStatus === 'All changes saved' && <span>{saveStatus}</span>}
            <span>{saveHint ?? 'Save to apply these settings to this agent.'}</span>
          </div>
        )}
        <SubmitButton
          disabled={pending || disabled}
          pendingLabel={saveState ? 'Saving…' : 'Working…'}
        >
          {pending ? (saveState ? 'Saving…' : 'Working…') : label}
        </SubmitButton>
      </div>
    </form>
  );
}
