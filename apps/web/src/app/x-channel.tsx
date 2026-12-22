import type { ReactNode } from 'react';

import Link from 'next/link';

import { changeManualXReplyReview } from '@/actions/manual-x-reply-review';
import { saveFeedGrant } from '@/actions/policy';
import { authorizeXAccount, saveXReplyConnection } from '@/actions/x-reply';
import { AccountPanel } from '@/app/ability-panel';
import { AbilityPlace } from '@/app/ability-place';
import { AbilityRow } from '@/app/ability-row';
import { type AgentRoutine, X_ACCOUNT_PANEL } from '@/app/agent-routines';
import { MoreOptions } from '@/app/more-options';
import { RoutineRows, type RoutineRowsInput } from '@/app/routine-rows';
import { SaveButton } from '@/app/save-button';
import { SettingSwitch } from '@/app/setting-switch';
import { WorkspaceForm } from '@/app/workspace-form';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { agentLinks } from '@/lib/agent-links';
import { X_DISCOVERY_ROUTINE, X_REPLY_ROUTINE } from '@/lib/runtime/routines/settings';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';

type XAccount = Awaited<ReturnType<typeof getXReplyConnection>>;
type XConnection = NonNullable<XAccount['connection']>;

const TIMELINE = 'timeline';

/** The X account an agent works from, and what it does there. */
export function XPlace({
  routines,
  ...input
}: RoutineRowsInput & {
  /** What it does on X, each with its state. */
  routines: AgentRoutine[];
}) {
  const { agentId, agentName, xAccount } = input;
  const { connection, connectionHealth, oauthConfigured, oauthStatus } = xAccount;
  const reading = input.enabledTools.includes('social.feed');
  const healthy = Boolean(connection && !connection.revokedAt);
  const unused =
    !connection &&
    !oauthStatus &&
    !reading &&
    routines.every(({ tone }) => tone === 'off') &&
    !xAccount.manualXReplyReview;
  const needsApproval =
    !xAccount.manualXReplyReview &&
    routines.some(
      ({ routine: { id }, state: { choice } }) =>
        (id === X_REPLY_ROUTINE || id === X_DISCOVERY_ROUTINE) &&
        (choice === 'ask' || choice === 'auto'),
    );
  return (
    <AbilityPlace
      id="x"
      title="X"
      unused={unused ? 'Post, reply, follow and answer messages' : undefined}
      panels={[X_ACCOUNT_PANEL, TIMELINE, ...routines.map(({ routine }) => routine.id)]}
      status={
        connection ? (
          <span data-problem={!healthy || undefined}>
            @{connection.username} · {connectionHealth}
          </span>
        ) : (
          'No account yet'
        )
      }
      action={
        <div className="ability-actions">
          {!healthy && oauthConfigured && (
            <ConnectButton agentId={agentId} connection={connection} />
          )}
          <AccountPanel
            id={X_ACCOUNT_PANEL}
            label={healthy || oauthConfigured ? 'Account' : connection ? 'Reconnect' : 'Connect'}
            title={connection ? `@${connection.username}` : 'Connect an X account'}
            description={
              connection
                ? connectionHealth
                : `Use an account that belongs to ${agentName}, not your personal one.`
            }
          >
            <XAccountOptions
              agentId={agentId}
              agentName={agentName}
              xAccount={xAccount}
              needsApproval={needsApproval}
            />
          </AccountPanel>
        </div>
      }
    >
      {oauthStatus === 'failed' && (
        <p role="alert" className="ability-answer" data-refused>
          X authorization could not be completed. Try connecting again.
        </p>
      )}
      {oauthStatus === 'cancelled' && (
        <p role="status" className="ability-answer">
          X authorization cancelled.
        </p>
      )}
      <RoutineRows {...input} routines={routines} />
      <AbilityRow
        id={TIMELINE}
        title="Read the home timeline"
        line={
          !reading
            ? undefined
            : healthy
              ? 'When it wants to'
              : connection
                ? 'Reconnect the X account'
                : 'Needs an X account'
        }
        problem={reading && !healthy}
        choice={{
          value: String(reading),
          options: [
            { value: 'false', label: 'Off' },
            { value: 'true', label: 'On' },
          ],
          name: 'enabled',
          values: [['agentId', agentId]],
          action: saveFeedGrant,
        }}
      />
    </AbilityPlace>
  );
}

function ConnectButton({
  agentId,
  connection,
}: {
  agentId: string;
  connection: XAccount['connection'];
}) {
  return (
    <form action={authorizeXAccount}>
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="connectionId" value={connection?.connectionId ?? ''} />
      <Button type="submit" size="sm" variant="outline">
        {connection ? 'Reconnect with X' : 'Connect with X'}
      </Button>
    </form>
  );
}

function XAccountOptions({
  agentId,
  agentName,
  xAccount: { connection, oauthConfigured, manualXReplyReview },
  needsApproval,
}: {
  agentId: string;
  agentName: string;
  xAccount: XAccount;
  /** Replies are on, so X's own approval is the next thing to sort out. */
  needsApproval: boolean;
}) {
  const token = <TokenConnection agentId={agentId} connection={connection} />;
  const approval: ReactNode = connection && (
    <PlatformApproval agentId={agentId} connection={connection} />
  );
  const approvalFirst = needsApproval && !connection?.aiReplyApprovedAt;
  // Without a sign-in at X the token is the only way in.
  const tokenFirst = !oauthConfigured && (!connection || Boolean(connection.revokedAt));
  return (
    <>
      {oauthConfigured && <ConnectButton agentId={agentId} connection={connection} />}
      {tokenFirst && token}
      {approvalFirst && approval}
      <SettingSwitch
        action={changeManualXReplyReview}
        fields={{ agentId }}
        enabled={manualXReplyReview}
        title="I post the replies myself"
        description={
          <>
            {agentName} only drafts. Each reply waits in{' '}
            <Link className="person-source-link" href={agentLinks.xReplies(agentId)}>
              X Reply Review
            </Link>{' '}
            for you to post on X.
          </>
        }
      />
      {(connection || !tokenFirst) && (
        <MoreOptions>
          {!approvalFirst && approval}
          {!tokenFirst && token}
          {connection && (
            <SaveButton
              action={saveXReplyConnection}
              label="Disconnect X account"
              confirm={`${agentName} can no longer read or write on X as @${connection.username}.`}
              values={[
                ['agentId', agentId],
                ['connectionId', connection.connectionId],
                ['disconnect', 'true'],
              ]}
            />
          )}
        </MoreOptions>
      )}
    </>
  );
}

function PlatformApproval({ agentId, connection }: { agentId: string; connection: XConnection }) {
  return (
    <WorkspaceForm
      action={saveXReplyConnection}
      variant="outline"
      label={connection.aiReplyApprovedAt ? 'X no longer approves this' : 'Confirm approval'}
    >
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="connectionId" value={connection.connectionId} />
      <input
        type="hidden"
        name="approval"
        value={connection.aiReplyApprovedAt ? 'remove' : 'confirm'}
      />
      {connection.aiReplyApprovedAt ? (
        <p>You confirmed that X approved AI replies on this account.</p>
      ) : (
        <>
          <p className="muted">
            X only allows AI-written replies from accounts it has approved in writing. Until you
            confirm that here, the agent drafts replies but cannot send them.
          </p>
          <Field orientation="horizontal">
            <input type="checkbox" id="x-record-approval" name="platformApproval" required />
            <FieldLabel htmlFor="x-record-approval">
              X has approved AI replies on this account in writing
            </FieldLabel>
          </Field>
        </>
      )}
    </WorkspaceForm>
  );
}

function TokenConnection({
  agentId,
  connection,
}: {
  agentId: string;
  connection: XAccount['connection'];
}) {
  return (
    <WorkspaceForm
      action={saveXReplyConnection}
      label={connection ? 'Replace X token' : 'Connect using token'}
      variant="outline"
    >
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="connectionId" value={connection?.connectionId ?? ''} />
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
          A user token with tweet.read, tweet.write and users.read access.
        </FieldDescription>
      </Field>
    </WorkspaceForm>
  );
}
