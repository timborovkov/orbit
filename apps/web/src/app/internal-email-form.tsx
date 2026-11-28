import { saveInternalEmail } from '@/actions/people';
import { WorkspaceField } from '@/app/workspace-field';
import { WorkspaceForm } from '@/app/workspace-form';
import { FieldGroup } from '@/components/ui/field';

export function InternalEmailForm({
  person,
}: {
  person?: { id: string; internalName: string | null };
}) {
  const prefix = person ? 'person-internal' : 'new-internal';
  return (
    <WorkspaceForm
      action={saveInternalEmail}
      label={person ? 'Confirm email' : 'Add internal contact'}
    >
      {person && <input type="hidden" name="personId" value={person.id} />}
      <FieldGroup>
        {!person?.internalName && (
          <WorkspaceField
            id={`${prefix}-name`}
            name="name"
            label="Display name"
            required
            maxLength={100}
          />
        )}
        <WorkspaceField
          id={`${prefix}-address`}
          name="address"
          label="Email address"
          type="email"
          required
          maxLength={320}
        />
        <label className="flex items-start gap-2">
          <input className="mt-1" name="confirmed" type="checkbox" required />I confirm this email
          address belongs to this person.
        </label>
      </FieldGroup>
    </WorkspaceForm>
  );
}
