import Link from 'next/link';

import { updateEmailMailbox } from '@/actions/email';
import { AccountPanel } from '@/app/ability-panel';
import { AbilityPlace } from '@/app/ability-place';
import type { AgentRoutine } from '@/app/agent-routines';
import { RoutineRows, type RoutineRowsInput } from '@/app/routine-rows';
import { SaveButton } from '@/app/save-button';
import { agentLinks } from '@/lib/agent-links';
import type { MailboxView } from '@/lib/server/email-queries';

const EMAIL_ACCOUNT_PANEL = 'email-account';
const notConfigured = 'Email is not set up on the server yet';

/** The agent's email address, and what it does with the mail. */
export function EmailPlace({
  mailbox,
  configured,
  routines,
  ...input
}: RoutineRowsInput & {
  mailbox: MailboxView['mailbox'];
  configured: boolean;
  routines: AgentRoutine[];
}) {
  const { agentId, agentName } = input;
  const enabled = mailbox?.enabled ?? false;
  const turn = (on: boolean, label: string) => (
    <SaveButton
      action={updateEmailMailbox}
      label={label}
      values={[
        ['agentId', agentId],
        ['enabled', String(on)],
      ]}
    />
  );
  return (
    <AbilityPlace
      id="email"
      title="Email"
      unused={
        mailbox
          ? undefined
          : configured
            ? 'An address of its own, and replies to what arrives'
            : notConfigured
      }
      setUp={configured ? turn(true, 'Create address') : <span />}
      status={
        mailbox && (
          <>
            <span className="email-address">{mailbox.address}</span> ·{' '}
            {enabled ? 'Receiving mail' : configured ? 'Switched off' : notConfigured}
          </>
        )
      }
      action={
        mailbox && (
          <div className="ability-actions">
            {!enabled && configured && turn(true, 'Turn on email')}
            <AccountPanel
              id={EMAIL_ACCOUNT_PANEL}
              label="Address"
              title="Email address"
              description={mailbox.address}
            >
              <Link className="person-source-link" href={agentLinks.email(agentId)}>
                Open the inbox
              </Link>
              <p className="muted">
                {enabled
                  ? `Switched off, ${agentName} receives no new mail.`
                  : `${agentName} receives no new mail.`}{' '}
                The address stays reserved for it.
              </p>
              {enabled ? turn(false, 'Turn off email') : configured && turn(true, 'Turn on email')}
            </AccountPanel>
          </div>
        )
      }
    >
      <RoutineRows {...input} routines={routines} />
    </AbilityPlace>
  );
}
