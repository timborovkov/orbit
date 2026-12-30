'use client';

import { useRef, useState } from 'react';

import { createApiTokenAction } from '@/actions/api-tokens';
import { WorkspaceField } from '@/app/workspace-field';
import { EditPanel } from '@/components/edit-panel';
import { Button } from '@/components/ui/button';
import { ChoiceSelect } from '@/components/ui/choice-select';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { API_TOKEN_EXPIRY_DAYS, API_TOKEN_SCOPE_HELP, scopeLabels } from '@/lib/api-tokens';
import type { Scope } from '@/lib/principal';

interface Token {
  name: string;
  token: string;
}

export function CreateToken() {
  const [created, setCreated] = useState<Token>();
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <EditPanel
        title="New API token"
        saveLabel="Create token"
        action={async (form) => {
          const result = await createApiTokenAction(form);
          if ('error' in result) return result;
          setCreated(result);
          return { message: 'Token created' };
        }}
        trigger={
          <Button ref={trigger} type="button" variant="outline" size="sm">
            New token
          </Button>
        }
      >
        <TokenFields />
      </EditPanel>
      {created && (
        <CreatedToken
          created={created}
          onClose={() => {
            // The token leaves the page together with the dialog.
            setCreated(undefined);
            requestAnimationFrame(() => trigger.current?.focus());
          }}
        />
      )}
    </>
  );
}

function TokenFields() {
  const [scope, setScope] = useState<Scope>('read');
  return (
    <>
      <WorkspaceField
        id="token-name"
        name="name"
        label="Name"
        description="Where it is used. Recent changes show this name."
        placeholder="Laptop"
        required
        maxLength={80}
      />
      <Field>
        <FieldLabel htmlFor="token-scope">What it may do</FieldLabel>
        <ChoiceSelect
          id="token-scope"
          name="scope"
          aria-describedby="token-scope-hint"
          value={scope}
          onValueChange={(value) => {
            setScope(value as Scope);
          }}
          options={(['read', 'operate', 'admin'] as const).map((value) => ({
            value,
            label: scopeLabels[value],
          }))}
        />
        <FieldDescription
          id="token-scope-hint"
          className={scope === 'admin' ? 'form-error' : undefined}
        >
          {API_TOKEN_SCOPE_HELP[scope]}
          {scope === 'admin' &&
            ' Anyone holding this token can take agents live and lift the global pause.'}
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="token-expiry">Ends after</FieldLabel>
        <ChoiceSelect
          id="token-expiry"
          name="expiresInDays"
          defaultValue="90"
          options={API_TOKEN_EXPIRY_DAYS.map((days) => ({
            value: String(days),
            label: `${days} days`,
          }))}
        />
      </Field>
    </>
  );
}

function CreatedToken({ created, onClose }: { created: Token; onClose: () => void }) {
  const [status, setStatus] = useState('');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="form-dialog"
        // A stray click must not lose what is shown only once.
        onPointerDownOutside={(event) => {
          event.preventDefault();
        }}
      >
        <DialogHeader className="form-dialog-header">
          <DialogTitle>Copy your token</DialogTitle>
          <DialogDescription>
            “{created.name}” is shown only this once. Keep it somewhere safe.
          </DialogDescription>
        </DialogHeader>
        <div className="form-dialog-body">
          <Field>
            <FieldLabel htmlFor="created-token">Token</FieldLabel>
            <Input
              id="created-token"
              readOnly
              value={created.token}
              className="api-token-secret"
              spellCheck={false}
              onFocus={(event) => {
                event.currentTarget.select();
              }}
            />
            <FieldDescription>
              Send it as <code>Authorization: Bearer &lt;token&gt;</code>.
            </FieldDescription>
          </Field>
        </div>
        <div className="form-dialog-footer">
          <span className="muted" role="status">
            {status}
          </span>
          <Button
            type="button"
            variant="outline"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(created.token);
                setStatus('Copied');
              } catch {
                setStatus('Select the token and copy it.');
              }
            }}
          >
            Copy token
          </Button>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
