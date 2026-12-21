'use client';

import { useActionState, useId, useState } from 'react';

import { approveOAuthAction, denyOAuthAction } from '@/actions/oauth';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SubmitButton } from '@/components/ui/submit-button';
import { API_TOKEN_SCOPE_HELP } from '@/lib/api-tokens';
import type { Scope } from '@/lib/principal';

// `@/lib/principal` holds the scope order but imports Node APIs; keep this list in step.
const scopes: readonly Scope[] = ['read', 'operate', 'admin'];
const scopeLabels: Record<Scope, string> = {
  read: 'Read',
  operate: 'Operate',
  admin: 'Admin',
};

export function ConsentForm({
  request,
  clientName,
  requestedScope,
}: {
  /** The original authorization request, re-validated by the server action. */
  request: string;
  clientName: string;
  requestedScope: Scope;
}) {
  // Full control is only ever an administrator's own choice, whatever the client asked for.
  const [scope, setScope] = useState<Scope>(requestedScope === 'admin' ? 'read' : requestedScope);
  const [state, approve, pending] = useActionState(approveOAuthAction, {});
  const id = useId();

  return (
    <form className="consent-form" action={approve}>
      <input type="hidden" name="request" value={request} />
      <fieldset className="consent-scopes" disabled={pending}>
        <legend>Access</legend>
        {scopes.map((value) => (
          <label key={value} className="consent-scope">
            <input
              type="radio"
              name="scope"
              value={value}
              checked={scope === value}
              onChange={() => setScope(value)}
            />
            <span>
              <strong>
                {scopeLabels[value]}
                {value === requestedScope && <span className="consent-requested">Requested</span>}
              </strong>
              <span className="muted">{API_TOKEN_SCOPE_HELP[value]}</span>
            </span>
          </label>
        ))}
        {scope === 'admin' && (
          <>
            <p className="form-error consent-warning" role="alert">
              Admin is full control. This client could take agents live and lift the global pause.
            </p>
            <label className="consent-confirm">
              <input type="checkbox" name="confirmAdmin" value="yes" required />
              <span>Give this client full control of Orbit</span>
            </label>
          </>
        )}
      </fieldset>
      <Field>
        <FieldLabel htmlFor={`${id}-name`}>Connection name</FieldLabel>
        <Input
          id={`${id}-name`}
          name="name"
          required
          maxLength={80}
          defaultValue={clientName.slice(0, 80)}
          autoComplete="off"
          aria-describedby={`${id}-name-hint`}
          disabled={pending}
        />
        <FieldDescription id={`${id}-name-hint`}>
          Audit entries show this name for everything the client does.
        </FieldDescription>
      </Field>
      {state.error && (
        <p role="alert" className="form-error">
          {state.error}
        </p>
      )}
      <div className="consent-actions">
        <Button
          type="submit"
          variant="outline"
          formAction={denyOAuthAction}
          formNoValidate
          disabled={pending}
        >
          Deny
        </Button>
        <SubmitButton className="login-submit" pendingLabel="Approving…">
          Approve
        </SubmitButton>
      </div>
    </form>
  );
}
