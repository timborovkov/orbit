import Link from 'next/link';

import { updateEmailMailbox } from '@/actions/email';
import { saveChannelGrant } from '@/actions/policy';
import { ChannelActivity, RoutineForm } from '@/app/channel-activity';
import { routineState } from '@/app/routine-summary';
import { SettingSwitch } from '@/app/setting-switch';
import { WorkspaceForm } from '@/app/workspace-form';
import { channelRoutines } from '@/lib/runtime/channels/registry';
import type { StoredAgentConfig } from '@/lib/runtime/config';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import { EMAIL_REPLY_ROUTINE } from '@/lib/runtime/routines/settings';
import type { getEmailInbox } from '@/lib/server/email-queries';
import type { getXReplyConnection } from '@/lib/server/x-reply-connection';

type Inbox = Awaited<ReturnType<typeof getEmailInbox>>;

/** The agent's email address, how it answers, and what else it may send. */
export function EmailChannel({
  agentId,
  agentName,
  version,
  config,
  mailbox,
  configured,
  xAccount,
  approvalTools,
  enabledTools,
}: {
  agentId: string;
  agentName: string;
  version: number;
  config: StoredAgentConfig;
  mailbox: Inbox['mailbox'];
  configured: boolean;
  xAccount: Awaited<ReturnType<typeof getXReplyConnection>>;
  approvalTools: string[];
  enabledTools: string[];
}) {
  const enabled = mailbox?.enabled ?? false;
  const tools = new Set(enabledTools);
  const routine = channelRoutines().find(({ id }) => id === EMAIL_REPLY_ROUTINE);
  const state =
    routine && routineState(routine, config, xAccount, enabled, new Set(approvalTools), tools);
  return (
    <div className="channel-page">
      <header className="editor-section-heading">
        <h2>Email</h2>
        <p className="muted">
          {agentName} gets its own address. Anyone who writes to it can get a reply.
        </p>
      </header>
      <MailboxPanel agentId={agentId} mailbox={mailbox} configured={configured} />
      <section className="channel-section" aria-labelledby="email-activities-heading">
        <h3 id="email-activities-heading">What {agentName} does with email</h3>
        <div className="routine-list">
          {routine && state && (
            <ChannelActivity id={routine.id} state={state} open>
              <RoutineForm
                agentId={agentId}
                version={version}
                routine={routine}
                state={state}
                connection={null}
              />
            </ChannelActivity>
          )}
        </div>
        <div className="setting-list">
          <SettingSwitch
            action={saveChannelGrant}
            fields={{ agentId, type: EMAIL_INTRODUCTION_ACTION }}
            enabled={tools.has(EMAIL_INTRODUCTION_ACTION)}
            title="Introduce people by email"
            description={
              <>
                Once both people agreed. You approve each email.{' '}
                <Link
                  className="person-source-link"
                  href={`/agents/${agentId}?tab=access&access=consent`}
                >
                  Who it may introduce
                </Link>
              </>
            }
          />
        </div>
      </section>
    </div>
  );
}

function mailboxStatus(mailbox: Inbox['mailbox'], configured: boolean) {
  if (mailbox?.enabled) return 'Receiving mail.';
  if (!configured)
    return 'Email is not set up for this workspace yet. Whoever runs the server needs to connect Resend.';
  return mailbox ? 'Switched off. New mail is not received.' : 'Orbit creates the address for you.';
}

function MailboxPanel({
  agentId,
  mailbox,
  configured,
}: {
  agentId: string;
  mailbox: Inbox['mailbox'];
  configured: boolean;
}) {
  const enabled = mailbox?.enabled ?? false;
  return (
    <section className="channel-account" aria-labelledby="mailbox-heading">
      <div className="channel-account-heading">
        <div>
          <h3 id="mailbox-heading">
            {mailbox ? (
              <span className="email-address">{mailbox.address}</span>
            ) : (
              'Give it an address'
            )}
          </h3>
          <p className="muted">
            {mailboxStatus(mailbox, configured)}
            {enabled && (
              <>
                {' '}
                <Link className="person-source-link" href={`/agents/${agentId}?tab=email`}>
                  Open the inbox
                </Link>
              </>
            )}
          </p>
        </div>
        <WorkspaceForm
          action={updateEmailMailbox}
          label={enabled ? 'Turn off email' : mailbox ? 'Turn on email' : 'Create address'}
          variant={enabled ? 'outline' : 'default'}
          disabled={!enabled && !configured}
        >
          <input type="hidden" name="agentId" value={agentId} />
          <input type="hidden" name="enabled" value={String(!enabled)} />
        </WorkspaceForm>
      </div>
    </section>
  );
}
