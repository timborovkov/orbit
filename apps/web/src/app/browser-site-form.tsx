'use client';

import { useId, useRef, useState, useTransition } from 'react';

import { removeBrowserSiteAction, saveBrowserSiteAction } from '@/actions/browser';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SubmitButton } from '@/components/ui/submit-button';

type Site = {
  domain: string;
  homeUrl: string;
  loginUrl: string | null;
  writeMode: 'read' | 'ask' | 'full';
  writesPerHour: number;
};

const writeModes = [
  { value: 'read', label: 'Read-only' },
  { value: 'ask', label: 'Ask first' },
  { value: 'full', label: 'Full control' },
];

const writeModeHelp = {
  read: 'The agent reads and searches. Nothing it does can change the site, except logging in.',
  ask: 'The agent proposes each change with the page and exact text. You approve it, and Orbit lets one change through.',
  full: 'The agent fills in forms, posts and clicks on its own, within the hourly limit. Every step is recorded with a screenshot.',
} as const;

/** Add a site to the agent, or change an added site's pages and what the agent may do there. */
export function BrowserSiteForm({ agentId, site }: { agentId: string; site?: Site }) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [mode, setMode] = useState<Site['writeMode']>(site?.writeMode ?? 'read');
  const [pending, startTransition] = useTransition();

  function run(action: (data: FormData) => Promise<{ error?: string; message?: string }>) {
    return (data: FormData) =>
      startTransition(async () => {
        setError('');
        setMessage('');
        try {
          const result = await action(data);
          if (result.error) setError(result.error);
          else {
            setMessage(result.message ?? 'Saved.');
            if (!site) {
              form.current?.reset();
              setMode('read');
            }
          }
        } catch {
          setError('Unable to save. Check your connection and try again.');
        }
      });
  }

  return (
    <div className="access-credential-forms">
      <form ref={form} action={run(saveBrowserSiteAction)} className="workspace-form">
        <fieldset disabled={pending} className="grid gap-4">
          <input type="hidden" name="agentId" value={agentId} />
          {site ? (
            <input type="hidden" name="domain" value={site.domain} />
          ) : (
            <Field>
              <FieldLabel htmlFor={`${id}-domain`}>Site</FieldLabel>
              <Input
                id={`${id}-domain`}
                name="domain"
                autoComplete="off"
                required
                maxLength={2048}
                placeholder="news.ycombinator.com"
                aria-describedby={`${id}-domain-help`}
              />
              <FieldDescription id={`${id}-domain-help`}>
                The agent may open this domain and its subdomains.
              </FieldDescription>
            </Field>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`${id}-mode`}>What the agent may do</FieldLabel>
              <ChoiceSelect
                id={`${id}-mode`}
                name="writeMode"
                defaultValue={mode}
                onValueChange={(value) => setMode(value as Site['writeMode'])}
                options={writeModes}
                aria-describedby={`${id}-mode-help`}
              />
              <FieldDescription id={`${id}-mode-help`}>{writeModeHelp[mode]}</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-limit`}>Changes per hour</FieldLabel>
              <Input
                id={`${id}-limit`}
                name="writesPerHour"
                type="number"
                min={1}
                max={120}
                required
                defaultValue={site?.writesPerHour ?? 10}
                aria-describedby={`${id}-limit-help`}
              />
              <FieldDescription id={`${id}-limit-help`}>
                The most changes the agent makes on this site in an hour, approved or not.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-home`}>Start page (optional)</FieldLabel>
              <Input
                id={`${id}-home`}
                name="homeUrl"
                type="url"
                autoComplete="off"
                maxLength={2048}
                defaultValue={site?.homeUrl}
                placeholder="https://…"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-login`}>Log-in page (optional)</FieldLabel>
              <Input
                id={`${id}-login`}
                name="loginUrl"
                type="url"
                autoComplete="off"
                maxLength={2048}
                defaultValue={site?.loginUrl ?? undefined}
                placeholder="https://…"
              />
            </Field>
          </div>
        </fieldset>
        <div className="workspace-form-footer">
          <SubmitButton disabled={pending} pendingLabel="Saving…">
            {site ? `Save ${site.domain}` : 'Add site'}
          </SubmitButton>
        </div>
      </form>
      {site && (
        <form action={run(removeBrowserSiteAction)} className="workspace-form">
          <input type="hidden" name="agentId" value={agentId} />
          <input type="hidden" name="domain" value={site.domain} />
          <FieldDescription>
            Removing the site also removes its account and signs the agent’s browser out of it.
          </FieldDescription>
          <div className="workspace-form-footer">
            <SubmitButton variant="destructive" disabled={pending} pendingLabel="Removing…">
              Remove {site.domain}
            </SubmitButton>
          </div>
        </form>
      )}
      {error ? <FieldError className="form-error">{error}</FieldError> : null}
      {message ? <p role="status">{message}</p> : null}
    </div>
  );
}
