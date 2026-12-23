'use client';

import { saveIntroductionConsent } from '@/actions/introductions';
import { linkFounderEmail } from '@/actions/people';
import { WorkspaceField, WorkspaceSelect } from '@/app/workspace-field';
import { EditPanel } from '@/components/edit-panel';
import { Button } from '@/components/ui/button';

/** Writes down what someone answered, for exactly the details this page shows. */
export function RecordAnswer({
  introductionId,
  personId,
  name,
  agreed,
  canAgree,
  disclosureDigest,
}: {
  introductionId: string;
  personId: string;
  name: string;
  /** They agreed before, so all that is left is to take it back. */
  agreed: boolean;
  canAgree: boolean;
  disclosureDigest?: string | null;
}) {
  const title = agreed ? `${name} changed their mind` : `What ${name} answered`;
  return (
    <EditPanel
      title={title}
      description={agreed ? 'The introduction stops, also after an approval.' : undefined}
      saveLabel={agreed ? 'Record revocation' : 'Record decision'}
      action={async (form) => {
        const result = await saveIntroductionConsent(form);
        return result.error ? result : { message: 'Recorded' };
      }}
      trigger={
        <Button type="button" variant="outline" size="sm">
          {agreed ? 'Record revocation' : 'Record decision'}
        </Button>
      }
    >
      <input type="hidden" name="introductionId" value={introductionId} />
      <input type="hidden" name="personId" value={personId} />
      {disclosureDigest && <input type="hidden" name="disclosureDigest" value={disclosureDigest} />}
      {agreed ? (
        <input type="hidden" name="decision" value="revoked" />
      ) : (
        <WorkspaceSelect
          id="introduction-decision"
          name="decision"
          label="Decision"
          initialValue=""
          options={[
            ...(canAgree ? [{ value: 'agreed', label: 'Agreed' }] : []),
            { value: 'declined', label: 'Declined' },
          ]}
        />
      )}
      <WorkspaceField
        id="introduction-evidence"
        name="evidence"
        label="How do you know?"
        description="Where they said it about these exact details."
        maxLength={1000}
        required
      />
    </EditPanel>
  );
}

export function AddFounderEmail({
  introductionId,
  personId,
  name,
  agentName,
}: {
  introductionId: string;
  personId: string;
  name: string;
  agentName: string;
}) {
  return (
    <EditPanel
      title={`${name}’s email address`}
      saveLabel="Add"
      action={linkFounderEmail}
      trigger={
        <Button type="button" variant="outline" size="sm">
          Add their email
        </Button>
      }
    >
      <input type="hidden" name="introductionId" value={introductionId} />
      <input type="hidden" name="personId" value={personId} />
      <WorkspaceField
        id="founder-email"
        name="address"
        label="Email address"
        description={`The one they wrote to ${agentName} from.`}
        type="email"
        required
        maxLength={320}
      />
      <WorkspaceField
        id="link-email-reason"
        name="reason"
        label="How do you know?"
        required
        maxLength={1000}
      />
    </EditPanel>
  );
}
