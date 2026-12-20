'use client';

import { useId, useRef, useState, useTransition } from 'react';

import { removeBrowserAccountAction, saveBrowserAccountAction } from '@/actions/browser';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SubmitButton } from '@/components/ui/submit-button';

type Account =
  { username: string; handle: string; hasTotp: boolean; disclosed: boolean } | undefined;

export function BrowserAccountForm({
  agentId,
  site,
  label,
  automationLabelHelp,
  account,
}: {
  agentId: string;
  site: string;
  label: string;
  automationLabelHelp: string;
  account: Account;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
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
            for (const name of ['password', 'totpSecret']) {
              const input = form.current?.elements.namedItem(name);
              if (input instanceof HTMLInputElement) input.value = '';
            }
          }
        } catch {
          setError('Unable to save. Check your connection and try again.');
        }
      });
  }

  return (
    <div className="access-credential-forms">
      <form ref={form} action={run(saveBrowserAccountAction)} className="workspace-form">
        <fieldset disabled={pending} className="grid gap-4">
          <input type="hidden" name="agentId" value={agentId} />
          <input type="hidden" name="site" value={site} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`${id}-username`}>{label} username or email</FieldLabel>
              <Input
                id={`${id}-username`}
                name="username"
                autoComplete="off"
                required
                maxLength={320}
                defaultValue={account?.username}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-handle`}>Public handle</FieldLabel>
              <Input
                id={`${id}-handle`}
                name="handle"
                autoComplete="off"
                required
                maxLength={42}
                defaultValue={account?.handle}
                aria-describedby={`${id}-handle-help`}
              />
              <FieldDescription id={`${id}-handle-help`}>
                The name others see, without @ or u/. Orbit uses it to keep the agent away from its
                own posts and other Orbit agents.
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-password`}>Password</FieldLabel>
              <Input
                id={`${id}-password`}
                name="password"
                type="password"
                autoComplete="new-password"
                required={!account}
                maxLength={512}
                placeholder={account ? 'Leave blank to keep the saved password' : undefined}
                aria-describedby={`${id}-password-help`}
              />
              <FieldDescription id={`${id}-password-help`}>
                Stored encrypted. It is typed only on {label}’s own pages and never shown again.
              </FieldDescription>
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor={`${id}-totp`}>Authenticator setup key (optional)</FieldLabel>
            <Input
              id={`${id}-totp`}
              name="totpSecret"
              type="password"
              autoComplete="off"
              maxLength={512}
              placeholder={
                account?.hasTotp
                  ? 'Leave blank to keep the saved key'
                  : 'Base32 key or otpauth:// link'
              }
              aria-describedby={`${id}-totp-help`}
            />
            <FieldDescription id={`${id}-totp-help`}>
              Lets the agent sign in again on its own. Without it, the agent reads emailed codes
              from its Orbit inbox, then waits for an administrator.
            </FieldDescription>
          </Field>
          {account?.hasTotp && (
            <Field orientation="horizontal">
              <Checkbox id={`${id}-remove-totp`} name="removeTotp" />
              <FieldLabel htmlFor={`${id}-remove-totp`}>
                Remove the saved authenticator key
              </FieldLabel>
            </Field>
          )}
          <Field orientation="horizontal">
            <Checkbox
              id={`${id}-disclosed`}
              name="disclosed"
              defaultChecked={account?.disclosed}
              aria-describedby={`${id}-disclosed-help`}
            />
            <div>
              <FieldLabel htmlFor={`${id}-disclosed`}>
                This account is labelled as automated
              </FieldLabel>
              <FieldDescription id={`${id}-disclosed-help`}>
                {automationLabelHelp} The agent cannot publish until this is confirmed.
              </FieldDescription>
            </div>
          </Field>
        </fieldset>
        <div className="workspace-form-footer">
          <SubmitButton disabled={pending} pendingLabel="Saving…">
            {account ? `Save ${label} account` : `Add ${label} account`}
          </SubmitButton>
        </div>
      </form>
      {account && (
        <form action={run(removeBrowserAccountAction)} className="workspace-form">
          <input type="hidden" name="agentId" value={agentId} />
          <input type="hidden" name="site" value={site} />
          <FieldDescription>
            Removing the account also signs the agent’s browser out of {label}.
          </FieldDescription>
          <div className="workspace-form-footer">
            <SubmitButton variant="destructive" disabled={pending} pendingLabel="Removing…">
              Remove {label} account
            </SubmitButton>
          </div>
        </form>
      )}
      {error ? <FieldError className="form-error">{error}</FieldError> : null}
      {message ? <p role="status">{message}</p> : null}
    </div>
  );
}
