import Link from 'next/link';

import { updateEmailMailbox } from '@/actions/email';
import type { AgentRoutine } from '@/app/agent-routines';
import { RoutineLinks } from '@/app/routine-links';
import { WorkspaceForm } from '@/app/workspace-form';
import { agentLinks } from '@/lib/agent-links';
import type { MailboxView } from '@/lib/server/email-queries';

/** The agent's email address. How it answers is one of its routines. */
export function EmailChannel({
  agentId,
  agentName,
  mailbox,
  configured,
  routines,
}: {
  agentId: string;
  agentName: string;
  mailbox: MailboxView['mailbox'];
  configured: boolean;
  routines: AgentRoutine[];
}) {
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
        <h3 id="email-activities-heading">What {agentName} does here</h3>
        <RoutineLinks agentId={agentId} routines={routines} />
      </section>
    </div>
  );
}

function mailboxStatus(mailbox: MailboxView['mailbox'], configured: boolean) {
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
  mailbox: MailboxView['mailbox'];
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
                <Link className="person-source-link" href={agentLinks.email(agentId)}>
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
