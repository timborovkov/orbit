import Link from 'next/link';

import { TriangleAlert } from 'lucide-react';

import { savePeopleGrant } from '@/actions/introductions';
import { changeManualXReplyReview } from '@/actions/manual-x-reply-review';
import { saveChannelGrant, saveConsent, saveConsentRequirements } from '@/actions/policy';
import { updateDmSettings } from '@/actions/x-dm';
import {
  authorizeXAccount,
  previewXPost,
  saveXReplyConnection,
  updateXPublishing,
} from '@/actions/x-reply';
import { ActionRequirementsForm } from '@/app/action-requirements-form';
import { ApprovalToolsForm } from '@/app/approval-tools-form';
import { IntroductionRecipientSettings } from '@/app/introduction-recipient-settings';
import { WorkspaceField, WorkspaceSelect } from '@/app/workspace-field';
import { WorkspaceForm } from '@/app/workspace-form';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import type { ConsentScope } from '@/lib/policy/scopes';
import { peopleGrants } from '@/lib/runtime/introductions/types';
import { xReplyReviewUrl } from '@/lib/runtime/x/manual-reply-input';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { X_REPLY_ACTION } from '@/lib/runtime/x/reply-input';
import type { getIntroductionRecipientSettings } from '@/lib/server/introduction-recipient-queries';
import type { getAgentWorkspace } from '@/lib/server/workspace-queries';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';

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
  xAccount,
}: {
  agentId: string;
  configurationVersion: number;
  approvalTools: string[];
  approvalExpiresAfterHours: number | null;
  approvalOnReject: 'continue' | 'end';
  approvalSpendCents: number | null;
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>;
  tregWrites?: { type: string; label: string }[];
  channelActions: {
    type: string;
    label: string;
    enabled: boolean;
    alwaysRequiresApproval: boolean;
  }[];
}) {
  return (
    <section className="access-workbench" data-testid="approval-settings">
      <div className="editor-section-heading">
        <h2>Approval rules</h2>
        <p className="muted">Actions that must wait for an administrator before continuing.</p>
      </div>
      <nav className="approval-jumps" aria-label="Approval settings">
        <a href="#approval-review-settings">Review policy</a>
        {channelActions.length > 0 && <a href="#channel-grants">Channel permissions</a>}
        <a href="#x-account">X account</a>
      </nav>
      <div id="approval-review-settings">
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
      </div>
      <section
        className="live-sending"
        data-testid="live-sending"
        aria-labelledby="live-sending-title"
      >
        <div className="live-sending-header">
          <TriangleAlert className="live-sending-icon" size={18} aria-hidden="true" />
          <div>
            <h3 id="live-sending-title">Live sending</h3>
            <p>
              These permissions allow outbound actions when the agent is Live. Review the connected
              accounts and mailboxes before enabling them.
            </p>
          </div>
        </div>
        <div className="access-card-stack">
          {channelActions.length > 0 && (
            <Card id="channel-grants" className="access-card shadow-none">
              <CardHeader className="pb-3">
                <CardTitle className="text-base" role="heading" aria-level={4}>
                  Channel permissions
                </CardTitle>
                <CardDescription>
                  Allow specific outbound actions on connected channels.
                </CardDescription>
              </CardHeader>
              <CardContent className="channel-grants-list">
                {channelActions.map((action) => (
                  <WorkspaceForm
                    key={action.type}
                    action={saveChannelGrant}
                    label={`${action.enabled ? 'Disable' : 'Enable'} ${action.label}`}
                  >
                    <input type="hidden" name="agentId" value={agentId} />
                    <input type="hidden" name="type" value={action.type} />
                    <input type="hidden" name="enabled" value={String(!action.enabled)} />
                    <p>
                      {action.label} · {action.enabled ? 'Enabled' : 'Disabled'}
                    </p>
                  </WorkspaceForm>
                ))}
              </CardContent>
            </Card>
          )}
          <XAccountSettings
            agentId={agentId}
            xAccount={xAccount}
            postingEnabled={channelActions.some(
              (action) => action.type === X_POST_ACTION && action.enabled,
            )}
          />
        </div>
      </section>
    </section>
  );
}

function XMentionPollStatus({
  connection,
}: {
  connection: NonNullable<Awaited<ReturnType<typeof getXReplyConnection>>['connection']>;
}) {
  if (!connection.mentionsEnabled) return null;
  const { mentionsPolledAt, mentionsPollResult } = connection;
  return (
    <FieldDescription>
      {mentionsPolledAt
        ? `${mentionsPolledAt.toISOString().slice(0, 16).replace('T', ' ')} UTC · ${mentionsPollResult}`
        : 'Waiting for the first mention poll.'}
    </FieldDescription>
  );
}

function DmSettings({
  agentId,
  connection,
}: {
  agentId: string;
  connection: NonNullable<Awaited<ReturnType<typeof getXReplyConnection>>['connection']>;
}) {
  return (
    <WorkspaceForm action={updateDmSettings} label="Save DM settings">
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="connectionId" value={connection.connectionId} />
      <FieldGroup>
        <Field orientation="horizontal">
          <input
            type="checkbox"
            name="enabled"
            id="dm-enabled"
            defaultChecked={Boolean(connection.dmEnabledAt)}
          />
          <FieldLabel htmlFor="dm-enabled">Enable DM inbox</FieldLabel>
        </Field>
        <Field>
          <FieldLabel htmlFor="dm-mode">DM replies</FieldLabel>
          <ChoiceSelect
            name="mode"
            id="dm-mode"
            defaultValue={connection.dmReplyMode}
            options={[
              { value: 'disabled', label: 'Disabled' },
              { value: 'approval', label: 'Require approval' },
              { value: 'automatic', label: 'Automatic' },
            ]}
          />
          <FieldDescription>
            Automatic sends replies to incoming DMs in Live. Shadow prepares drafts.
          </FieldDescription>
        </Field>
      </FieldGroup>
      <p>
        {!connection.dmEnabledAt
          ? 'DM inbox off'
          : connection.revokedAt || !connection.dmScopes
            ? 'Reconnect with X to grant DM access'
            : 'DM access ready'}
      </p>
      {connection.dmPollResult && (
        <p>
          {connection.dmPolledAt?.toISOString().slice(0, 16).replace('T', ' ')}{' '}
          {connection.dmPollResult}
        </p>
      )}
    </WorkspaceForm>
  );
}

function ManualReplyReviewSetting({ agentId, enabled }: { agentId: string; enabled: boolean }) {
  return (
    <WorkspaceForm
      action={changeManualXReplyReview}
      variant="outline"
      label={enabled ? 'Disable manual X reply review' : 'Enable manual X reply review'}
    >
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="enabled" value={String(!enabled)} />
      <p>Manual X reply review is {enabled ? 'on' : 'off'}.</p>
      <p className="muted">When enabled, unsent drafts move to review and you send replies on X.</p>
      <Link href={xReplyReviewUrl(agentId)}>Open X Reply Review</Link>
    </WorkspaceForm>
  );
}

function XAccountSettings({
  agentId,
  xAccount,
  postingEnabled,
}: {
  agentId: string;
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>;
  postingEnabled: boolean;
}) {
  const { connection, connectionHealth, oauthConfigured, oauthStatus } = xAccount;
  const connectionId = connection?.connectionId ?? '';
  return (
    <Card id="x-account" className="access-card shadow-none">
      <CardHeader className="pb-3">
        <CardTitle className="text-base" role="heading" aria-level={4}>
          X account
        </CardTitle>
        <CardDescription>
          {connection
            ? `@${connection.username} · ${connectionHealth}`
            : 'Connect the dedicated X account for this agent.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="access-card-stack">
        <ManualReplyReviewSetting agentId={agentId} enabled={xAccount.manualXReplyReview} />
        {oauthStatus === 'failed' && (
          <p role="alert" className="form-error">
            X authorization could not be completed. Try connecting again.
          </p>
        )}
        {oauthStatus === 'cancelled' && <p role="status">X authorization cancelled.</p>}
        {oauthConfigured && (
          <form action={authorizeXAccount}>
            <input type="hidden" name="agentId" value={agentId} />
            <input type="hidden" name="connectionId" value={connectionId} />
            <Button type="submit">{connection ? 'Reconnect with X' : 'Connect with X'}</Button>
          </form>
        )}
        <WorkspaceForm
          action={saveXReplyConnection}
          label={connection ? 'Replace X token' : 'Connect using token'}
        >
          <input type="hidden" name="agentId" value={agentId} />
          <input type="hidden" name="connectionId" value={connectionId} />
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="x-user-token">X user access token</FieldLabel>
              <Input
                id="x-user-token"
                name="token"
                type="password"
                autoComplete="new-password"
                aria-describedby="x-user-token-help"
                required
                maxLength={4096}
              />
              <FieldDescription id="x-user-token-help">
                Use a user token with tweet.read, tweet.write and users.read access.
              </FieldDescription>
            </Field>
          </FieldGroup>
        </WorkspaceForm>
        {connection && (
          <WorkspaceForm
            action={saveXReplyConnection}
            label={
              connection.aiReplyApprovedAt ? 'Remove X approval confirmation' : 'Record X approval'
            }
          >
            <input type="hidden" name="agentId" value={agentId} />
            <input type="hidden" name="connectionId" value={connection.connectionId} />
            <input
              type="hidden"
              name="approval"
              value={connection.aiReplyApprovedAt ? 'remove' : 'confirm'}
            />
            {connection.aiReplyApprovedAt ? (
              <p>Written X approval confirmed.</p>
            ) : (
              <Field orientation="horizontal">
                <input type="checkbox" id="x-record-approval" name="platformApproval" required />
                <FieldLabel htmlFor="x-record-approval">
                  I confirm prior written approval from X for AI replies on this account.
                </FieldLabel>
              </Field>
            )}
          </WorkspaceForm>
        )}
        {connection && (
          <>
            <DmSettings key={connection.connectionId} agentId={agentId} connection={connection} />
            <WorkspaceForm
              key={connection.connectionId}
              action={updateXPublishing}
              label="Save X settings"
            >
              <input type="hidden" name="agentId" value={agentId} />
              <input type="hidden" name="connectionId" value={connection.connectionId} />
              <FieldGroup>
                <Field orientation="horizontal">
                  <input
                    type="checkbox"
                    id="x-mentions"
                    name="mentionsEnabled"
                    defaultChecked={connection.mentionsEnabled}
                  />
                  <FieldLabel htmlFor="x-mentions">Check for mentions every 15 minutes</FieldLabel>
                </Field>
                <XMentionPollStatus connection={connection} />
                <Field>
                  <FieldLabel htmlFor="x-post-interval">Posting interval (hours)</FieldLabel>
                  <Input
                    id="x-post-interval"
                    name="postIntervalHours"
                    type="number"
                    min={6}
                    max={168}
                    defaultValue={connection.postIntervalHours ?? ''}
                    aria-describedby="x-interval-help"
                  />
                  <FieldDescription id="x-interval-help">
                    Enter 6 to 168 hours. Leave blank to disable scheduling.
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="x-public-material">Approved public material</FieldLabel>
                  <Textarea
                    id="x-public-material"
                    name="postPublicMaterial"
                    maxLength={4000}
                    defaultValue={connection.postPublicMaterial}
                    aria-describedby="x-material-help"
                  />
                  <FieldDescription id="x-material-help">
                    Only include information this agent can publish.
                  </FieldDescription>
                </Field>
                <Field orientation="horizontal">
                  <input
                    type="checkbox"
                    id="x-auto-post"
                    name="postAutomatic"
                    defaultChecked={connection.postAutomatic}
                  />
                  <FieldLabel htmlFor="x-auto-post">
                    Allow automatic scheduled posts in Live
                  </FieldLabel>
                </Field>
              </FieldGroup>
            </WorkspaceForm>
            <WorkspaceForm action={previewXPost} label="Preview X post" disabled={!postingEnabled}>
              <input type="hidden" name="agentId" value={agentId} />
              <input type="hidden" name="connectionId" value={connection.connectionId} />
              <p>Preview drafts go to Approvals.</p>
            </WorkspaceForm>
          </>
        )}
        {connection && (
          <WorkspaceForm
            action={saveXReplyConnection}
            variant="destructive"
            label="Disconnect X account"
          >
            <input type="hidden" name="agentId" value={agentId} />
            <input type="hidden" name="connectionId" value={connection.connectionId} />
            <input type="hidden" name="disconnect" value="true" />
          </WorkspaceForm>
        )}
      </CardContent>
    </Card>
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
        <h2>Recipient consent</h2>
        <p className="muted">
          <Link href="/people/introductions">People introductions</Link> require agreement from both
          people on the proposed disclosure.
        </p>
      </div>
      <IntroductionRecipientSettings agentId={agentId} settings={recipientSettings} />
      <section className="space-y-4" aria-labelledby="people-permissions">
        <h3 id="people-permissions">People permissions</h3>
        <div className="grid gap-4 md:grid-cols-2">
          {peopleGrants.map(({ type, label, description }) => {
            const enabled = grantedTools.has(type);
            return (
              <WorkspaceForm
                key={type}
                action={savePeopleGrant}
                label={`${enabled ? 'Disable' : 'Enable'} ${label.toLowerCase()}`}
              >
                <input type="hidden" name="agentId" value={agentId} />
                <input type="hidden" name="type" value={type} />
                <input type="hidden" name="enabled" value={String(!enabled)} />
                <p>
                  <strong>{label}</strong> · {enabled ? 'Enabled' : 'Disabled'}
                </p>
                <p className="muted">{description}</p>
              </WorkspaceForm>
            );
          })}
        </div>
      </section>
      <ActionRequirementsForm
        agentId={agentId}
        idPrefix="consent-tool"
        options={consentOptions}
        selected={consentRequiredTools}
        action={saveConsentRequirements}
        label="Save consent requirements"
        legend="Require recipient consent"
        description="Actions that need recorded permission from everyone involved."
      />
      <div className="consent-records-block">
        <h3 className="consent-records-title">Existing consents</h3>
        {consents.length > 0 ? (
          <ul className="policy-records" aria-label="Recent consent records">
            {consents.map((record) => (
              <li key={JSON.stringify([record.recipient, record.scope])}>
                <strong>{record.recipient}</strong> · {actionLabels[record.scope]} ·{' '}
                {record.granted ? 'Granted' : 'Revoked'}
                <p className="field-hint">{record.evidence}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted consent-records-empty">No consent records yet.</p>
        )}
      </div>
      <h3 className="form-subheading">Record a recipient’s decision</h3>
      <WorkspaceForm action={saveConsent} label="Save consent">
        <input type="hidden" name="agentId" value={agentId} />
        <FieldGroup className="form-fields">
          <WorkspaceField
            id="consent-recipient"
            name="recipient"
            label="Recipient ID"
            maxLength={120}
            required
            description="For X replies, enter the author’s numeric user ID with the x: prefix, such as x:12345."
          />
          <div className="form-grid">
            <WorkspaceSelect
              id="consent-scope"
              name="scope"
              label="Consent scope"
              initialValue="introduce"
              options={[...consentOptions, { value: X_REPLY_ACTION, label: 'X replies' }]}
            />
            <WorkspaceSelect
              id="consent-outcome"
              name="outcome"
              label="Recipient decision"
              initialValue="grant"
              options={[
                { value: 'grant', label: 'Grant' },
                { value: 'revoke', label: 'Revoke' },
              ]}
            />
          </div>
          <WorkspaceField
            id="consent-evidence"
            name="evidence"
            label="Evidence reference"
            maxLength={1000}
            required
            description="Add a link or a note showing where the recipient gave or withdrew permission."
          />
        </FieldGroup>
      </WorkspaceForm>
    </section>
  );
}
