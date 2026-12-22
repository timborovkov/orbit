'use client';

import { type FormEvent, useId, useRef, useState, useTransition } from 'react';

import Link from 'next/link';

import { useHydrated } from '@/app/use-hydrated';
import { useLeaveGuard } from '@/app/use-leave-guard';
import { DiscardDialog } from '@/components/discard-dialog';
import { MarkdownEditor } from '@/components/markdown-editor';
import { MarkdownText } from '@/components/markdown-text';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { type BriefText, briefTexts } from '@/lib/brief-texts';
import { type FormValues, withChanges } from '@/lib/form-values';

/**
 * A brief as a text to read. Edit opens one part of it where it stands, and saving sends the
 * others back as they were when editing began.
 */
export function WrittenSections({
  texts,
  values,
  action,
  rewrite,
}: {
  texts: Record<BriefText, string>;
  /** Everything the action saves, as it is saved now. */
  values: FormValues;
  action: (form: FormData) => Promise<{ error?: string; message?: string }>;
  /** Where the agent itself can be asked for a better text. */
  rewrite?: { label: string; href: Record<BriefText, string> };
}) {
  const hydrated = useHydrated();
  const { toast } = useToast();
  const id = useId();
  const sections = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<{ name: BriefText; saved: FormValues; text: string }>();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const guard = useLeaveGuard(editing !== undefined && draft !== editing.text);

  function open(name: BriefText) {
    setEditing({ name, saved: values, text: texts[name] });
    setDraft(texts[name]);
    setError(undefined);
  }
  function close() {
    const name = editing?.name;
    setEditing(undefined);
    setError(undefined);
    requestAnimationFrame(() => {
      sections.current?.querySelector<HTMLElement>(`[data-edit="${name}"]`)?.focus();
    });
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || pending) return;
    const { name, saved } = editing;
    const change = new FormData();
    change.set(name, draft);
    startTransition(async () => {
      setError(undefined);
      try {
        const result = await action(withChanges(saved, [name], change));
        if (result.error) {
          setError(result.error);
          return;
        }
        startTransition(close);
        toast(result.message ?? 'Saved');
      } catch {
        setError('Unable to save. Check your connection and try again.');
      }
    });
  }

  return (
    <div className="written-sections" ref={sections}>
      {briefTexts.map(({ name, label, hint, placeholder, maxLength }) => {
        const heading = `${id}-${name}`;
        if (editing?.name !== name)
          return (
            <section key={name} className="written-section" aria-labelledby={heading}>
              <header>
                <h2 id={heading}>{label}</h2>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-edit={name}
                  disabled={!hydrated || pending}
                  aria-label={`Edit ${label}`}
                  onClick={() => {
                    guard.request(() => {
                      open(name);
                    });
                  }}
                >
                  Edit
                </Button>
              </header>
              {texts[name].trim() ? (
                <div className="markdown-preview written-text">
                  <MarkdownText>{texts[name]}</MarkdownText>
                </div>
              ) : (
                <p className="written-empty">Nothing written yet. {hint}</p>
              )}
            </section>
          );
        return (
          <section key={name} className="written-section" aria-labelledby={heading}>
            <header>
              <h2 id={heading}>{label}</h2>
              {rewrite && (
                <Link className="text-action" href={rewrite.href[name]}>
                  {rewrite.label}
                </Link>
              )}
            </header>
            <form
              onSubmit={save}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || event.defaultPrevented || pending) return;
                event.preventDefault();
                guard.request(close);
              }}
            >
              <p id={`${heading}-hint`} className="muted">
                {hint}
              </p>
              <MarkdownEditor
                aria-labelledby={heading}
                aria-describedby={`${heading}-hint`}
                name={name}
                value={draft}
                onValueChange={setDraft}
                maxLength={maxLength}
                placeholder={placeholder}
                readOnly={pending}
                autoFocus
                compact
                minimalToolbar
              />
              {error && (
                <p role="alert" className="form-error">
                  {error}
                </p>
              )}
              <div className="written-actions">
                <Button type="submit" disabled={pending}>
                  {pending ? 'Saving…' : 'Save'}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => {
                    guard.request(close);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          </section>
        );
      })}
      <DiscardDialog {...guard.dialog} />
    </div>
  );
}
