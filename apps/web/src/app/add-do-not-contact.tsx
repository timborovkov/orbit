'use client';

import { Plus } from 'lucide-react';

import { addDoNotContactAction } from '@/actions/do-not-contact';
import { WorkspaceField } from '@/app/workspace-field';
import { EditPanel } from '@/components/edit-panel';
import { Button } from '@/components/ui/button';

export function AddDoNotContact() {
  return (
    <EditPanel
      title="Add a contact"
      description="Every agent stops writing to them, also what already waits to be sent."
      saveLabel="Add"
      action={async (form) => {
        const result = await addDoNotContactAction(form);
        return result.error ? result : { message: 'Added to the list' };
      }}
      trigger={
        <Button type="button">
          <Plus size={16} aria-hidden="true" />
          Add contact
        </Button>
      }
    >
      <WorkspaceField
        id="blocked-contact"
        name="contact"
        label="Contact"
        description="An email address, an X @handle or a Reddit u/name."
        required
        maxLength={320}
      />
      <WorkspaceField id="blocked-reason" name="reason" label="Reason" required maxLength={500} />
    </EditPanel>
  );
}
