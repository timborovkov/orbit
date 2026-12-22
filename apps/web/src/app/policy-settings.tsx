import Link from 'next/link';

import { savePeopleGrant } from '@/actions/introductions';
import { saveConsent, saveConsentRequirements } from '@/actions/policy';
import { ActionRequirementsForm } from '@/app/action-requirements-form';
import { ApprovalToolsForm } from '@/app/approval-tools-form';
import { IntroductionRecipientSettings } from '@/app/introduction-recipient-settings';
import { SettingSwitch } from '@/app/setting-switch';
import { WorkspaceField, WorkspaceSelect } from '@/app/workspace-field';
import { WorkspaceForm } from '@/app/workspace-form';
import { FieldGroup } from '@/components/ui/field';
import type { ConsentScope } from '@/lib/policy/scopes';
import { peopleGrants } from '@/lib/runtime/introductions/types';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import type { getIntroductionRecipientSettings } from '@/lib/server/introduction-recipient-queries';
import type { getAgentWorkspace } from '@/lib/server/workspace-queries';

type Workspace = NonNullable<Awaited<ReturnType<typeof getAgentWorkspace>>>;

const actionLabels = {
  introduce: 'Introductions',
  escalate: 'Escalations',
  [X_REPLY_ACTION]: 'X replies',
} as Record<string, string>;

const consentOptions = [
  { value: 'introduce', label: 'Introductions' },
  { value: 'escalate', label: 'Escalations' },
];

export function ReviewSettings({
  agentId,
  configurationVersion,
  approvalTools,
  approvalExpiresAfterHours,
  approvalOnReject,
  approvalSpendCents,
  channelActions,
  tregWrites = [],
}: {
  agentId: string;
  configurationVersion: number;
  approvalTools: string[];
  approvalExpiresAfterHours: number | null;
  approvalOnReject: 'continue' | 'end';
  approvalSpendCents: number | null;
  tregWrites?: { type: string; label: string }[];
  channelActions: {
    type: string;
    label: string;
    alwaysRequiresApproval: boolean;
  }[];
}) {
  return (
    <section className="access-workbench" data-testid="approval-settings">
      <div className="editor-section-heading">
        <h2>Ask me first</h2>
        <p className="muted">
          Switch on what must wait in Approvals for your yes, whatever its channels say. The rest
          follows what you chose for each channel.
        </p>
      </div>
      <ApprovalToolsForm
        agentId={agentId}
        configurationVersion={configurationVersion}
        approvalTools={approvalTools}
        approvalExpiresAfterHours={approvalExpiresAfterHours}
        approvalOnReject={approvalOnReject}
        approvalSpendCents={approvalSpendCents}
        channelActions={[
          ...channelActions.filter((action) => !action.alwaysRequiresApproval),
          ...tregWrites,
        ]}
      />
    </section>
  );
}

export function ConsentSettings({
  agentId,
  consents,
  recipientSettings,
  consentRequiredTools,
  enabledTools,
}: {
  agentId: string;
  consents: Workspace['consents'];
  recipientSettings: Awaited<ReturnType<typeof getIntroductionRecipientSettings>>;
  enabledTools: string[];
  consentRequiredTools: ConsentScope[];
}) {
  const grantedTools = new Set(enabledTools);
  return (
    <section className="access-workbench">
      <div className="editor-section-heading">
        <h2>People and introductions</h2>
        <p className="muted">
          Let the agent look people up and suggest that two of them meet.{' '}
          <Link href="/people/introductions">Introductions</Link> go ahead only once both agree.
        </p>
      </div>
      <IntroductionRecipientSettings agentId={agentId} settings={recipientSettings} />
      <section className="space-y-4" aria-labelledby="people-permissions">
        <h3 id="people-permissions">What it may do</h3>
        <div className="setting-list">
          {peopleGrants.map(({ type, label, description }) => (
            <SettingSwitch
              key={type}
              action={savePeopleGrant}
              fields={{ agentId, type }}
              enabled={grantedTools.has(type)}
              title={label}
              description={description}
            />
          ))}
        </div>
      </section>
      <ActionRequirementsForm
        agentId={agentId}
        idPrefix="consent-tool"
        options={consentOptions}
        selected={consentRequiredTools}
        action={saveConsentRequirements}
        label="Save consent requirements"
        legend="Get their consent first"
        description="The agent does these only when everyone involved has said yes."
      />
      <div className="consent-records-block">
        <h3 className="consent-records-title">Who has said yes or no</h3>
        {consents.length > 0 ? (
          <ul className="policy-records" aria-label="Recent consent records">
            {consents.map((record) => (
              <li key={JSON.stringify([record.recipient, record.scope])}>
                <strong>{record.recipient}</strong> · {actionLabels[record.scope]} ·{' '}
                {record.granted ? 'Yes' : 'No'}
                <p className="field-hint">{record.evidence}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted consent-records-empty">Nobody yet.</p>
        )}
      </div>
      <h3 className="form-subheading">Record someone’s answer</h3>
      <WorkspaceForm action={saveConsent} label="Save answer">
        <input type="hidden" name="agentId" value={agentId} />
        <FieldGroup className="form-fields">
          <WorkspaceField
            id="consent-recipient"
            name="recipient"
            label="Person"
            maxLength={120}
            required
            description="The ID they appear under above. For someone on X, that is x: and their numeric user ID, such as x:12345."
          />
          <div className="form-grid">
            <WorkspaceSelect
              id="consent-scope"
              name="scope"
              label="What they answered about"
              initialValue="introduce"
              options={[...consentOptions, { value: X_REPLY_ACTION, label: 'X replies' }]}
            />
            <WorkspaceSelect
              id="consent-outcome"
              name="outcome"
              label="Their answer"
              initialValue="grant"
              options={[
                { value: 'grant', label: 'Yes' },
                { value: 'revoke', label: 'No' },
              ]}
            />
          </div>
          <WorkspaceField
            id="consent-evidence"
            name="evidence"
            label="Where they said it"
            maxLength={1000}
            required
            description="A link or a short description, so you can check it later."
          />
        </FieldGroup>
      </WorkspaceForm>
    </section>
  );
}
