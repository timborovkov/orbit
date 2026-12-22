'use client';

import { addDoNotContactAction } from '@/actions/do-not-contact';
import { WorkspaceField } from '@/app/workspace-field';
import { EditPanel } from '@/components/edit-panel';
import { Button } from '@/components/ui/button';

/** Puts who the agent writes with on the do-not-contact list, from where they are read. */
export function StopContact({ contact, name = contact }: { contact: string; name?: string }) {
  return (
    <EditPanel
      title="Stop contact"
      description={`No agent writes to ${name} any more, and answers still waiting are not sent.`}
      saveLabel="Stop contact"
      trigger={
        <Button type="button" variant="outline" size="sm">
          Stop contact
        </Button>
      }
      action={async (form) => {
        const result = await addDoNotContactAction(form);
        return result.error ? result : { message: `${name} is not contacted any more.` };
      }}
    >
      <input type="hidden" name="contact" value={contact} />
      <WorkspaceField
        id="stop-contact-reason"
        name="reason"
        label="Reason"
        maxLength={500}
        placeholder="They asked us to stop"
        required
      />
    </EditPanel>
  );
}
