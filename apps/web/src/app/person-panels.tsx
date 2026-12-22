'use client';

import { useState } from 'react';

import { Plus } from 'lucide-react';

import { addPersonContact, linkPersonIdentity, saveInternalEmail } from '@/actions/people';
import { WorkspaceField } from '@/app/workspace-field';
import { EditPanel } from '@/components/edit-panel';
import { Button } from '@/components/ui/button';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { Field, FieldLabel } from '@/components/ui/field';

/** What a link needs to know about an account: the record it was seen in and its revision. */
export interface LinkedAccount {
  id: string;
  label: string;
  sourceId: string | null;
  revision: number;
}

export function AccountInputs({
  name,
  account,
}: {
  name: 'identity' | 'target';
  account: LinkedAccount;
}) {
  return (
    <>
      <input type="hidden" name={name} value={account.id} />
      <input type="hidden" name={`${name}Source`} value={account.sourceId ?? ''} />
      <input type="hidden" name={`${name}Revision`} value={account.revision} />
    </>
  );
}

function EmailFields({ named }: { named: boolean }) {
  return (
    <>
      {!named && (
        <WorkspaceField id="person-name" name="name" label="Name" required maxLength={100} />
      )}
      <WorkspaceField
        id="person-address"
        name="address"
        label="Email address"
        type="email"
        required
        maxLength={320}
      />
      <label className="check-line">
        <input type="checkbox" name="confirmed" required />
        This address belongs to this person.
      </label>
    </>
  );
}

export function AddPerson() {
  return (
    <EditPanel
      title="Add a person"
      description="Someone you know, whom agents may introduce others to."
      saveLabel="Add"
      action={saveInternalEmail}
      trigger={
        <Button type="button">
          <Plus size={16} aria-hidden="true" />
          Add person
        </Button>
      }
    >
      <EmailFields named={false} />
    </EditPanel>
  );
}

type Way = 'email' | 'phone' | 'instagram';

/** Adds an address, a number or an account to someone. */
export function AddContact({ personId, named }: { personId: string; named: boolean }) {
  return (
    <EditPanel
      title="Add a way to reach them"
      saveLabel="Add"
      action={(form) =>
        form.get('kind') === 'email' ? saveInternalEmail(form) : addPersonContact(form)
      }
      trigger={
        <Button type="button" variant="outline" size="sm">
          Add
        </Button>
      }
    >
      <input type="hidden" name="personId" value={personId} />
      <ContactFields named={named} />
    </EditPanel>
  );
}

function ContactFields({ named }: { named: boolean }) {
  const [kind, setKind] = useState<Way>('email');
  return (
    <>
      <Field>
        <FieldLabel htmlFor="person-contact-kind">What</FieldLabel>
        <ChoiceSelect
          id="person-contact-kind"
          name="kind"
          value={kind}
          onValueChange={(value) => {
            setKind(value as Way);
          }}
          options={[
            { value: 'email', label: 'Email address' },
            { value: 'phone', label: 'Phone number' },
            { value: 'instagram', label: 'Instagram account' },
          ]}
        />
      </Field>
      {kind === 'email' && <EmailFields named={named} />}
      {kind === 'phone' && (
        <WorkspaceField
          id="person-phone"
          name="label"
          label="Phone number"
          description="With the country code."
          placeholder="+442079460000"
          required
          maxLength={16}
        />
      )}
      {kind === 'instagram' && (
        <>
          <WorkspaceField
            id="person-instagram"
            name="label"
            label="Instagram handle"
            required
            maxLength={31}
          />
          <details>
            <summary>More options</summary>
            <WorkspaceField
              className="mt-3"
              id="person-instagram-id"
              name="providerAccountId"
              label="Instagram account ID"
              maxLength={128}
            />
          </details>
        </>
      )}
    </>
  );
}

/** Says that an account found elsewhere belongs to this person too. */
export function LinkPerson({
  account,
  targets,
  name,
}: {
  account: LinkedAccount;
  /** The accounts of this person that a record vouches for. */
  targets: LinkedAccount[];
  name: string;
}) {
  return (
    <EditPanel
      title={`${account.label} is ${name}`}
      description="Their conversations and what agents know come together here. You can undo this."
      saveLabel="Same person"
      action={(form) => {
        const target = targets.find(({ id }) => id === form.get('target'));
        form.set('targetSource', target?.sourceId ?? '');
        form.set('targetRevision', String(target?.revision ?? ''));
        return linkPersonIdentity(form);
      }}
      trigger={
        <Button type="button" size="sm">
          Same person
        </Button>
      }
    >
      <AccountInputs name="identity" account={account} />
      {targets.length > 1 ? (
        <Field>
          <FieldLabel htmlFor="link-target">Which of their accounts shows it</FieldLabel>
          <ChoiceSelect
            id="link-target"
            name="target"
            defaultValue={targets[0].id}
            options={targets.map(({ id, label }) => ({ value: id, label }))}
          />
        </Field>
      ) : (
        <input type="hidden" name="target" value={targets[0].id} />
      )}
      <WorkspaceField
        id="link-reason"
        name="reason"
        label="How do you know?"
        required
        maxLength={1000}
      />
    </EditPanel>
  );
}
