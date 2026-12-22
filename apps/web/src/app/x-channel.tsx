import Link from 'next/link';

import { CircleCheck } from 'lucide-react';

import { changeManualXReplyReview } from '@/actions/manual-x-reply-review';
import { authorizeXAccount, saveXReplyConnection } from '@/actions/x-reply';
import type { AgentRoutine } from '@/app/agent-routines';
import { RoutineLinks } from '@/app/routine-links';
import { SettingSwitch } from '@/app/setting-switch';
import { WorkspaceForm } from '@/app/workspace-form';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { X_DISCOVERY_ROUTINE, X_REPLY_ROUTINE } from '@/lib/runtime/routines/settings';
import { xReplyReviewUrl } from '@/lib/runtime/x/manual-reply-input';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';

type XAccount = Awaited<ReturnType<typeof getXReplyConnection>>;
type XConnection = NonNullable<XAccount['connection']>;

/** The X account an agent works from. What it does there is in its routines. */
export function XChannel({
  agentId,
  agentName,
  xAccount,
  routines,
}: {
  agentId: string;
  agentName: string;
  xAccount: XAccount;
  /** What it does on X, each with its state. */
  routines: AgentRoutine[];
}) {
  const repliesOn = routines.some(
    ({ routine: { id }, state: { choice } }) =>
      (id === X_REPLY_ROUTINE || id === X_DISCOVERY_ROUTINE) &&
      (choice === 'ask' || choice === 'auto'),
  );
  return (
    <div className="channel-page">
      <header className="editor-section-heading">
        <h2>X</h2>
        <p className="muted">The account {agentName} works from.</p>
      </header>
      <XAccountPanel
        agentId={agentId}
        agentName={agentName}
        xAccount={xAccount}
        needsApproval={repliesOn && !xAccount.manualXReplyReview}
      />
      <section className="channel-section" aria-labelledby="x-activities-heading">
        <h3 id="x-activities-heading">What {agentName} does here</h3>
        <RoutineLinks agentId={agentId} routines={routines} />
      </section>
    </div>
  );
}

function XAccountPanel({
  agentId,
  agentName,
  xAccount,
  needsApproval,
}: {
  agentId: string;
  agentName: string;
  xAccount: XAccount;
  /** Replies are on, so X's own approval is the next thing to sort out. */
  needsApproval: boolean;
}) {
  const { connection, connectionHealth, oauthConfigured, oauthStatus } = xAccount;
  const connectionId = connection?.connectionId ?? '';
  const healthy = connection && !connection.revokedAt;
  return (
    <section id="x-account" className="channel-account" aria-labelledby="x-account-heading">
      <div className="channel-account-heading">
        <div>
          <h3 id="x-account-heading">
            {connection ? `@${connection.username}` : 'Connect an X account'}
          </h3>
          <p className="muted">
            {connection
              ? connectionHealth
              : `Use an account that belongs to ${agentName}, not your personal one.`}
          </p>
        </div>
        {healthy && (
          <span className="state-label" data-tone="ok">
            <CircleCheck size={13} aria-hidden="true" /> Connected
          </span>
        )}
        {oauthConfigured && (
          <form action={authorizeXAccount}>
            <input type="hidden" name="agentId" value={agentId} />
            <input type="hidden" name="connectionId" value={connectionId} />
            <Button type="submit" variant={healthy ? 'outline' : 'default'}>
              {connection ? 'Reconnect with X' : 'Connect with X'}
            </Button>
          </form>
        )}
      </div>
      {oauthStatus === 'failed' && (
        <p role="alert" className="form-error">
          X authorization could not be completed. Try connecting again.
        </p>
      )}
      {oauthStatus === 'cancelled' && <p role="status">X authorization cancelled.</p>}
      {connection && needsApproval && !connection.aiReplyApprovedAt && (
        <PlatformApproval agentId={agentId} connection={connection} />
      )}
      <AccountOptions
        agentId={agentId}
        agentName={agentName}
        xAccount={xAccount}
        needsApproval={needsApproval}
      />
    </section>
  );
}

function AccountOptions({
  agentId,
  agentName,
  xAccount: { connection, oauthConfigured, manualXReplyReview },
  needsApproval,
}: {
  agentId: string;
  agentName: string;
  xAccount: XAccount;
  needsApproval: boolean;
}) {
  // Searching works without an account, so an administrator can post those replies by hand.
  const postsByHand = (
    <SettingSwitch
      action={changeManualXReplyReview}
      fields={{ agentId }}
      enabled={manualXReplyReview}
      title="I post the replies myself"
      description={
        <>
          {agentName} only drafts. Each reply waits in{' '}
          <Link className="person-source-link" href={xReplyReviewUrl(agentId)}>
            X Reply Review
          </Link>{' '}
          for you to post on X.
        </>
      }
    />
  );
  if (!connection)
    return (
      <details className="channel-more" open={!oauthConfigured || manualXReplyReview}>
        <summary>Other ways to set this up</summary>
        {postsByHand}
        <TokenConnection agentId={agentId} connection={connection} />
      </details>
    );
  return (
    <details className="channel-more">
      <summary>Account options</summary>
      {postsByHand}
      {(connection.aiReplyApprovedAt ?? !needsApproval) && (
        <PlatformApproval agentId={agentId} connection={connection} />
      )}
      <TokenConnection agentId={agentId} connection={connection} />
    </details>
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
    <>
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
    </>
  );
}
