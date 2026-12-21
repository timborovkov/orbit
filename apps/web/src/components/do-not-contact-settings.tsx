'use client';

import { useId, useRef, useState, useTransition } from 'react';

import { Plus, UserRoundX } from 'lucide-react';

import { addDoNotContactAction, removeDoNotContactAction } from '@/actions/do-not-contact';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { LibraryEmpty, LibraryTable } from '@/components/library-table';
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
import { SubmitButton } from '@/components/ui/submit-button';
import { formatShortTimestamp } from '@/lib/format';

export interface DoNotContactItem {
  recipient: string;
  label: string;
  channel: string;
  source: 'opt-out' | 'admin';
  evidence: string;
  addedBy: string;
  createdAt: string;
}

function sourceLabel(item: DoNotContactItem) {
  return item.source === 'opt-out' ? 'Opted out' : 'Added by hand';
}

function Added({ item }: { item: DoNotContactItem }) {
  return (
    <>
      {item.source === 'opt-out' ? `Told ${item.addedBy}` : item.addedBy} ·{' '}
      {formatShortTimestamp(item.createdAt)}
    </>
  );
}

export function DoNotContactSettings({
  items,
  total,
  search,
}: {
  items: DoNotContactItem[];
  total: number;
  search: string;
}) {
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState<DoNotContactItem | null>(null);
  const dialogTrigger = useRef<HTMLElement | null>(null);
  const headingId = useId();

  function removeButton(item: DoNotContactItem) {
    return (
      <Button
        type="button"
        variant="destructive"
        size="sm"
        aria-label={`Remove ${item.label}`}
        onClick={() => setRemoving(item)}
      >
        Remove
      </Button>
    );
  }

  return (
    <section aria-labelledby={headingId} className="settings-section">
      <div className="settings-section-heading">
        <div>
          <h2 id={headingId}>Do not contact</h2>
          <p className="muted">
            No agent may email, message or reply to anyone here. People who ask an agent to stop are
            added automatically.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={(event) => {
            dialogTrigger.current = event.currentTarget;
            setOpen(true);
          }}
        >
          <Plus size={16} aria-hidden="true" />
          Add contact
        </Button>
      </div>

      {(search || total > items.length) && (
        <form method="get" action="/settings" role="search" className="settings-search">
          <Input
            name="contact"
            type="search"
            defaultValue={search}
            maxLength={200}
            aria-label="Find a contact"
            placeholder="Find an address or handle"
          />
          <Button type="submit" variant="outline">
            Search
          </Button>
          <span className="muted">
            {search ? `${items.length} found` : `Newest ${items.length} of ${total}`}
          </span>
        </form>
      )}

      {!items.length ? (
        <LibraryEmpty
          icon={<UserRoundX />}
          title={search ? 'No match' : 'Nobody is on the list'}
          description={
            search
              ? 'No entry contains that text. Clear the search to see the newest entries.'
              : 'Someone who replies “stop” or “unsubscribe” is added here. You can also add people yourself.'
          }
        />
      ) : (
        <>
          <LibraryTable columns={['Contact', 'Channel', 'Reason']}>
            {items.map((item) => (
              <tr key={item.recipient}>
                <td>
                  <span className="library-primary">{item.label}</span>
                  <div className="library-secondary">{item.evidence}</div>
                </td>
                <td>
                  <span className="library-meta">{item.channel}</span>
                </td>
                <td>
                  <span className="state-label">{sourceLabel(item)}</span>
                  <div className="library-secondary">
                    <Added item={item} />
                  </div>
                </td>
                <td>{removeButton(item)}</td>
              </tr>
            ))}
          </LibraryTable>

          <ul className="library-card-list">
            {items.map((item) => (
              <li key={item.recipient} className="library-card">
                <div className="library-card-copy">
                  <span className="library-primary">{item.label}</span>
                  <div className="library-secondary">{item.evidence}</div>
                  <div className="library-secondary">
                    {item.channel} · {sourceLabel(item)}
                  </div>
                  <div className="library-meta">
                    <Added item={item} />
                  </div>
                </div>
                {removeButton(item)}
              </li>
            ))}
          </ul>
        </>
      )}

      <AddContactDialog
        open={open}
        onOpenChange={setOpen}
        onCloseAutoFocus={() => dialogTrigger.current?.focus()}
      />

      <ConfirmDialog
        open={Boolean(removing)}
        title="Let agents contact them again?"
        description={
          removing?.source === 'opt-out' ? (
            <>
              {removing.label} asked an agent to stop. Remove them only if they want to hear from
              you again, or the entry is wrong.
            </>
          ) : (
            <>Agents will be able to contact {removing?.label} again.</>
          )
        }
        confirmLabel="Remove"
        pendingLabel="Removing…"
        onConfirm={async () => {
          if (!removing) return;
          const data = new FormData();
          data.set('recipient', removing.recipient);
          await removeDoNotContactAction(data);
        }}
        onClose={() => setRemoving(null)}
      />
    </section>
  );
}

const emptyEntry = { contact: '', reason: '' };

function AddContactDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  // Kept in state because a form action clears its fields, also when Orbit refuses the entry.
  const [entry, setEntry] = useState(emptyEntry);
  const formId = useId();

  function changeOpen(next: boolean, saved = false) {
    if (pending && !saved) return;
    if (!next) {
      setError(undefined);
      setEntry(emptyEntry);
    }
    onOpenChange(next);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => changeOpen(next)}>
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
        <DialogHeader className="form-dialog-header">
          <DialogTitle>Add contact</DialogTitle>
          <DialogDescription>
            Every agent stops contacting them, including actions already waiting to send.
          </DialogDescription>
        </DialogHeader>
        <form
          className="form-dialog-form"
          action={(data) => {
            startTransition(async () => {
              setError(undefined);
              try {
                const result = await addDoNotContactAction(data);
                if (result.error) setError(result.error);
                else changeOpen(false, true);
              } catch {
                setError('Unable to add them. Check your connection and try again.');
              }
            });
          }}
        >
          <div className="form-dialog-body">
            <FieldGroup className="form-fields">
              <Field>
                <FieldLabel htmlFor={`${formId}-contact`}>Contact</FieldLabel>
                <Input
                  id={`${formId}-contact`}
                  name="contact"
                  value={entry.contact}
                  onChange={(event) => setEntry({ ...entry, contact: event.target.value })}
                  required
                  maxLength={320}
                  autoComplete="off"
                  spellCheck={false}
                  aria-describedby={`${formId}-contact-hint`}
                  disabled={pending}
                />
                <FieldDescription id={`${formId}-contact-hint`}>
                  An email address, an X @handle or a Reddit u/name.
                </FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor={`${formId}-reason`}>Reason</FieldLabel>
                <Input
                  id={`${formId}-reason`}
                  name="reason"
                  value={entry.reason}
                  onChange={(event) => setEntry({ ...entry, reason: event.target.value })}
                  required
                  maxLength={500}
                  autoComplete="off"
                  disabled={pending}
                />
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
            <SubmitButton disabled={pending} pendingLabel="Adding…">
              {pending ? 'Adding…' : 'Add contact'}
            </SubmitButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
