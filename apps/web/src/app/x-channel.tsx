import type { ReactNode } from 'react';

import Link from 'next/link';

import { CircleCheck } from 'lucide-react';

import { changeManualXReplyReview } from '@/actions/manual-x-reply-review';
import { saveFeedGrant } from '@/actions/policy';
import {
  authorizeXAccount,
  previewXPost,
  saveXReplyConnection,
  updateXPublicMaterial,
} from '@/actions/x-reply';
import { ChannelActivity, RoutineForm } from '@/app/channel-activity';
import { XSearchFields } from '@/app/discovery-fields';
import { routineState } from '@/app/routine-summary';
import { SettingSwitch } from '@/app/setting-switch';
import { WorkspaceForm } from '@/app/workspace-form';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import { discoverySettings, type StoredAgentConfig } from '@/lib/runtime/config';
import {
  X_DISCOVERY_ROUTINE,
  X_DM_ROUTINE,
  X_PUBLISH_ROUTINE,
  X_REPLY_ROUTINE,
} from '@/lib/runtime/routines/settings';
import { followingRoutine } from '@/lib/runtime/x/following/settings';
import { xReplyReviewUrl } from '@/lib/runtime/x/manual-reply-input';
import { X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { configuredXQueries } from '@/lib/runtime/x/search-query';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';

type XAccount = Awaited<ReturnType<typeof getXReplyConnection>>;
type XConnection = NonNullable<XAccount['connection']>;

const pollTime = (at: Date) => `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** Everything an agent does on X: its account, its activities and what each one may send. */
export function XChannel({
  agentId,
  agentName,
  version,
  config,
  xAccount,
  approvalTools,
  enabledTools,
}: {
  agentId: string;
  agentName: string;
  version: number;
  config: StoredAgentConfig;
  xAccount: XAccount;
  approvalTools: string[];
  enabledTools: string[];
}) {
  const { connection } = xAccount;
  const tools = new Set(enabledTools);
  const approvals = new Set(approvalTools);
  const routines = new Map(channelRoutines().map((routine) => [routine.id, routine]));
  const discovery = discoverySettings(config);

  const posting = !xAccount.manualXReplyReview;
  const repliesOn = [X_REPLY_ROUTINE, X_DISCOVERY_ROUTINE].some((id) => {
    const routine = routines.get(id);
    if (!routine) return false;
    const { choice } = routineState(routine, config, xAccount, false, approvals, tools);
    return choice === 'ask' || choice === 'auto';
  });

  function activity(
    id: string,
    {
      hint,
      search,
      more,
    }: {
      hint?: ReactNode;
      search?: ReactNode;
      /** Shown below the form once the activity runs. */
      more?: ReactNode;
    } = {},
  ) {
    const routine = routines.get(id);
    if (!routine) return null;
    const state = routineState(routine, config, xAccount, false, approvals, tools);
    return (
      <ChannelActivity id={id} state={state}>
        <RoutineForm
          agentId={agentId}
          version={version}
          routine={routine}
          state={state}
          connection={connection}
          permissions={tools}
          hint={hint}
          search={search}
        />
        {state.choice !== 'off' && more}
      </ChannelActivity>
    );
  }

  return (
    <div className="channel-page">
      <header className="editor-section-heading">
        <h2>X</h2>
        <p className="muted">
          Connect the account {agentName} works from, then choose what it does there.
        </p>
      </header>
      <XAccountPanel
        agentId={agentId}
        agentName={agentName}
        xAccount={xAccount}
        needsApproval={repliesOn && posting}
      />
      <section className="channel-section" aria-labelledby="x-activities-heading">
        <h3 id="x-activities-heading">What {agentName} does on X</h3>
        <div className="routine-list">
          {activity(X_REPLY_ROUTINE, {
            hint: connection && <MentionStatus connection={connection} />,
          })}
          {activity(X_DISCOVERY_ROUTINE, {
            search: (
              <XSearchFields
                key={JSON.stringify([discovery, config.xSearchQuerySettings])}
                agentId={agentId}
                prefix="agent"
                initialQueries={configuredXQueries(config)}
                initialMaxPosts={discovery.maxPosts}
                initialFilters={discovery.filters}
              />
            ),
          })}
          {activity(X_PUBLISH_ROUTINE, {
            more: connection && (
              <PublicFacts
                agentId={agentId}
                connection={connection}
                postingAllowed={tools.has(X_POST_ACTION)}
              />
            ),
          })}
          {activity(X_DM_ROUTINE, {
            hint: connection?.dmPollResult && (
              <p className="channel-note">
                {connection.dmPolledAt && `${pollTime(connection.dmPolledAt)} · `}
                {connection.dmPollResult}
              </p>
            ),
          })}
          {activity(followingRoutine, {
            more: (
              <Link className="person-source-link" href={`/agents/${agentId}?tab=following`}>
                See who it follows
              </Link>
            ),
          })}
        </div>
        <div className="setting-list">
          <SettingSwitch
            action={saveFeedGrant}
            fields={{ agentId, type: 'social.feed' }}
            enabled={tools.has('social.feed')}
            title="Read its home timeline"
            description={
              tools.has('social.feed') && !connection
                ? 'Needs an X account.'
                : 'Lets it scroll the account’s own feed for context.'
            }
          />
        </div>
      </section>
    </div>
  );
}

function MentionStatus({ connection }: { connection: XConnection }) {
  if (!connection.mentionsEnabled) return null;
  const { mentionsPolledAt, mentionsPollResult, ownRepliesPollResult } = connection;
  return (
    <div className="muted" role="status">
      <p>
        {mentionsPolledAt
          ? `Last checked ${pollTime(mentionsPolledAt)} · ${mentionsPollResult}`
          : 'The first check for mentions has not run yet.'}
      </p>
      {ownRepliesPollResult && <p>{ownRepliesPollResult}</p>}
    </div>
  );
}

function PublicFacts({
  agentId,
  connection,
  postingAllowed,
}: {
  agentId: string;
  connection: XConnection;
  postingAllowed: boolean;
}) {
  return (
    <section className="activity-extra" aria-labelledby="public-facts-heading">
      <h4 id="public-facts-heading">Facts it may share</h4>
      <WorkspaceForm
        key={connection.connectionId}
        action={updateXPublicMaterial}
        label="Save facts"
        preserveValues
      >
        <input type="hidden" name="agentId" value={agentId} />
        <input type="hidden" name="connectionId" value={connection.connectionId} />
        <Field>
          <FieldLabel htmlFor="x-public-material">Safe to publish</FieldLabel>
          <Textarea
            id="x-public-material"
            className="writing-area"
            name="postPublicMaterial"
            maxLength={4000}
            defaultValue={connection.postPublicMaterial}
            placeholder="Launch dates, public numbers, product names…"
            aria-describedby="x-material-help"
          />
          <FieldDescription id="x-material-help">
            Posts may quote anything written here, so leave out what is not public.
          </FieldDescription>
        </Field>
      </WorkspaceForm>
      <WorkspaceForm
        action={previewXPost}
        label="Draft an example post"
        variant="outline"
        disabled={!postingAllowed}
      >
        <input type="hidden" name="agentId" value={agentId} />
        <input type="hidden" name="connectionId" value={connection.connectionId} />
        <p className="muted">
          See what it would write. The draft goes to Approvals and is not published.
        </p>
      </WorkspaceForm>
    </section>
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
