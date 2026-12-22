'use client';

import { useId, useRef, useState, useTransition } from 'react';

import { KeyRound, Plus } from 'lucide-react';

import { createApiTokenAction, revokeApiTokenAction } from '@/actions/api-tokens';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { EmptyState } from '@/components/empty-state';
import { LibraryTable } from '@/components/library-table';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { SubmitButton } from '@/components/ui/submit-button';
import { API_TOKEN_EXPIRY_DAYS, API_TOKEN_SCOPE_HELP } from '@/lib/api-tokens';
import { formatShortTimestamp } from '@/lib/format';
import type { Scope } from '@/lib/principal';

export interface ApiTokenListItem {
  id: string;
  name: string;
  scope: Scope;
  displayPrefix: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  status: 'active' | 'expired' | 'revoked';
}

const scopeLabels: Record<Scope, string> = {
  read: 'Read',
  operate: 'Operate',
  admin: 'Admin',
};
const statusLabels: Record<ApiTokenListItem['status'], string> = {
  active: 'Active',
  expired: 'Expired',
  revoked: 'Revoked',
};

function TokenDates({ token }: { token: ApiTokenListItem }) {
  return (
    <>
      Created {formatShortTimestamp(token.createdAt)} · Expires{' '}
      {formatShortTimestamp(token.expiresAt)} · Last used{' '}
      {token.lastUsedAt ? formatShortTimestamp(token.lastUsedAt) : 'never'}
    </>
  );
}

export function ApiTokensSettings({ items }: { items: ApiTokenListItem[] }) {
  const [open, setOpen] = useState(false);
  const [created, setCreated] = useState<{ token: string; name: string } | null>(null);
  const [revoking, setRevoking] = useState<ApiTokenListItem | null>(null);
  const dialogTrigger = useRef<HTMLElement | null>(null);
  const headingId = useId();

  function revokeButton(token: ApiTokenListItem) {
    if (token.status !== 'active') return null;
    return (
      <Button
        type="button"
        variant="destructive"
        size="sm"
        aria-label={`Revoke ${token.name}`}
        onClick={() => setRevoking(token)}
      >
        Revoke
      </Button>
    );
  }

  return (
    <section aria-labelledby={headingId} className="settings-section">
      <div className="settings-section-heading">
        <div>
          <h2 id={headingId}>API tokens</h2>
          <p className="muted">
            Personal tokens let scripts, CLIs and local AI clients manage Orbit. Each request acts
            as the token’s name in the audit log.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={(event) => {
            dialogTrigger.current = event.currentTarget;
            setCreated(null);
            setOpen(true);
          }}
        >
          <Plus size={16} aria-hidden="true" />
          New token
        </Button>
      </div>

      {!items.length ? (
        <EmptyState icon={<KeyRound />} title="No API tokens yet">
          Create a token for a script or local client. Admin access is never the default.
        </EmptyState>
      ) : (
        <>
          <LibraryTable columns={['Token', 'Scope', 'Status']}>
            {items.map((token) => (
              <tr key={token.id}>
                <td>
                  <span className="library-primary">{token.name}</span>
                  <div className="library-secondary">
                    <code>{token.displayPrefix}…</code> · <TokenDates token={token} />
                  </div>
                </td>
                <td>
                  <span className="library-meta">{scopeLabels[token.scope]}</span>
                </td>
                <td>
                  <span className="state-label">{statusLabels[token.status]}</span>
                </td>
                <td>{revokeButton(token)}</td>
              </tr>
            ))}
          </LibraryTable>

          <ul className="library-card-list">
            {items.map((token) => (
              <li key={token.id} className="library-card">
                <div className="library-card-copy">
                  <span className="library-primary">{token.name}</span>
                  <div className="library-secondary">
                    <code>{token.displayPrefix}…</code> · {scopeLabels[token.scope]} ·{' '}
                    {statusLabels[token.status]}
                  </div>
                  <div className="library-meta">
                    <TokenDates token={token} />
                  </div>
                </div>
                {revokeButton(token)}
              </li>
            ))}
          </ul>
        </>
      )}

      <CreateTokenDialog
        open={open}
        created={created}
        onCreated={setCreated}
        onOpenChange={setOpen}
        onCloseAutoFocus={() => {
          // Drop the plaintext once the dialog has finished closing.
          setCreated(null);
          dialogTrigger.current?.focus();
        }}
      />

      <ConfirmDialog
        open={Boolean(revoking)}
        title="Revoke token?"
        description={
          <>
            Revoke “{revoking?.name}”? Clients using it lose access immediately. This cannot be
            undone.
          </>
        }
        confirmLabel="Revoke"
        pendingLabel="Revoking…"
        onConfirm={async () => {
          if (!revoking) return;
          const data = new FormData();
          data.set('tokenId', revoking.id);
          await revokeApiTokenAction(data);
        }}
        onClose={() => setRevoking(null)}
      />
    </section>
  );
}

function CreateTokenDialog({
  open,
  created,
  onCreated,
  onOpenChange,
  onCloseAutoFocus,
}: {
  open: boolean;
  created: { token: string; name: string } | null;
  onCreated: (created: { token: string; name: string }) => void;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  const [scope, setScope] = useState<Scope>('read');
  const [expiry, setExpiry] = useState('90');
  const formId = useId();

  function changeOpen(next: boolean) {
    if (pending) return;
    if (!next) {
      setError(undefined);
      setScope('read');
      setExpiry('90');
    }
    onOpenChange(next);
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent
        className="form-dialog"
        showCloseButton={!pending}
        onPointerDownOutside={(event) => {
          event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onCloseAutoFocus();
        }}
      >
        {created ? (
          <CreatedToken created={created} onDone={() => changeOpen(false)} />
        ) : (
          <>
            <DialogHeader className="form-dialog-header">
              <DialogTitle>New API token</DialogTitle>
              <DialogDescription>
                The token is shown once. Orbit stores only its hash.
              </DialogDescription>
            </DialogHeader>
            <form
              className="form-dialog-form"
              action={(data) => {
                startTransition(async () => {
                  setError(undefined);
                  try {
                    const result = await createApiTokenAction(data);
                    if ('error' in result) setError(result.error);
                    else onCreated(result);
                  } catch {
                    setError('Unable to create the token. Check your connection and try again.');
                  }
                });
              }}
            >
              <div className="form-dialog-body">
                <input type="hidden" name="scope" value={scope} />
                <input type="hidden" name="expiresInDays" value={expiry} />
                <FieldGroup className="form-fields">
                  <Field>
                    <FieldLabel htmlFor={`${formId}-name`}>Name</FieldLabel>
                    <Input
                      id={`${formId}-name`}
                      name="name"
                      required
                      maxLength={80}
                      autoComplete="off"
                      aria-describedby={`${formId}-name-hint`}
                      disabled={pending}
                    />
                    <FieldDescription id={`${formId}-name-hint`}>
                      Where it is used, for example “Laptop CLI”. Audit entries show this name.
                    </FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${formId}-scope`}>Scope</FieldLabel>
                    <Select
                      value={scope}
                      onValueChange={(value) => setScope(value as Scope)}
                      disabled={pending}
                    >
                      <SelectTrigger
                        id={`${formId}-scope`}
                        aria-describedby={`${formId}-scope-hint`}
                        className="w-full"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="read">Read</SelectItem>
                        <SelectItem value="operate">Operate</SelectItem>
                        <SelectItem value="admin">Admin (full control, use with care)</SelectItem>
                      </SelectContent>
                    </Select>
                    <FieldDescription
                      id={`${formId}-scope-hint`}
                      className={scope === 'admin' ? 'form-error' : undefined}
                    >
                      {API_TOKEN_SCOPE_HELP[scope]}
                      {scope === 'admin' &&
                        ' Anyone holding this token can take agents live and lift the global pause.'}
                    </FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${formId}-expiry`}>Expires after</FieldLabel>
                    <Select value={expiry} onValueChange={setExpiry} disabled={pending}>
                      <SelectTrigger id={`${formId}-expiry`} className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {API_TOKEN_EXPIRY_DAYS.map((days) => (
                          <SelectItem key={days} value={String(days)}>
                            {days} days
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                </FieldGroup>
              </div>
              <div className="form-dialog-footer">
                {error && (
                  <p role="alert" className="form-error">
                    {error}
                  </p>
                )}
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  onClick={() => changeOpen(false)}
                >
                  Cancel
                </Button>
                <SubmitButton disabled={pending} pendingLabel="Creating…">
                  Create token
                </SubmitButton>
              </div>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function CreatedToken({
  created,
  onDone,
}: {
  created: { token: string; name: string };
  onDone: () => void;
}) {
  const [status, setStatus] = useState('');
  const fieldId = useId();

  return (
    <>
      <DialogHeader className="form-dialog-header">
        <DialogTitle>Copy your token</DialogTitle>
        <DialogDescription>
          This is the only time “{created.name}” is shown. Store it somewhere safe now.
        </DialogDescription>
      </DialogHeader>
      <div className="form-dialog-body">
        <Field>
          <FieldLabel htmlFor={fieldId}>Token</FieldLabel>
          <Input
            id={fieldId}
            readOnly
            value={created.token}
            className="api-token-secret"
            spellCheck={false}
            onFocus={(event) => event.currentTarget.select()}
          />
          <FieldDescription>
            Send it as <code>Authorization: Bearer &lt;token&gt;</code>. Revoke it here if it leaks.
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
        <Button type="button" onClick={onDone}>
          Done
        </Button>
      </div>
    </>
  );
}
