import { removeBrowserAccountAction, saveBrowserAccountAction } from '@/actions/browser';
import { Moment } from '@/app/moment';
import { CheckField } from '@/app/routine-fields';
import { SaveButton } from '@/app/save-button';
import { EditRow } from '@/components/edit-row';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { getBrowserWorkspace } from '@/lib/server/browser-queries';

type Account = Awaited<ReturnType<typeof getBrowserWorkspace>>['sites'][number]['account'];

const statusLabels = {
  unknown: 'Not checked yet',
  active: 'Signed in',
  needs_login: 'Sign-in failed',
  challenge: 'Needs you',
  failed: 'Browser refused',
} as const;

/** Whether the agent can work with its log-in on a site, in one line. */
export function LoginState({ account }: { account: NonNullable<Account> }) {
  return (
    <>
      @{account.handle} · {statusLabels[account.status]}
      {account.disclosed ? '' : ' · Not labelled as automated'}
    </>
  );
}

export const loginProblem = (account: Account) =>
  Boolean(
    account &&
    (!account.disclosed || (account.status !== 'active' && account.status !== 'unknown')),
  );

/** The agent's own log-in on one site. */
export function BrowserLogin({
  agentId,
  site,
  label,
  title,
  automationLabelHelp,
  account,
}: {
  agentId: string;
  site: string;
  /** The site as people call it. */
  label: string;
  title: string;
  automationLabelHelp: string;
  account: Account;
}) {
  const id = `login-${site}`;
  return (
    <EditRow
      key={account?.id ?? 'new'}
      label={title}
      value={account ? <LoginState account={account} /> : 'None'}
      unset={!account}
      problem={loginProblem(account)}
      description={
        account && (
          <>
            {(account.statusDetail ?? statusLabels[account.status]).replace(/\.$/, '')}
            {account.checkedAt && (
              <>
                {' · checked '}
                <Moment at={account.checkedAt.toISOString()} as="distance" />
              </>
            )}
          </>
        )
      }
      action={saveBrowserAccountAction}
      saveLabel={account ? 'Save log-in' : 'Add log-in'}
      aside={
        account && (
          <SaveButton
            action={removeBrowserAccountAction}
            label="Remove log-in"
            confirm={`This also signs the agent’s browser out of ${label}.`}
            values={[
              ['agentId', agentId],
              ['site', site],
            ]}
          />
        )
      }
    >
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="site" value={site} />
      <Field>
        <FieldLabel htmlFor={`${id}-username`}>Username or email</FieldLabel>
        <Input
          id={`${id}-username`}
          name="username"
          autoComplete="off"
          required
          maxLength={320}
          defaultValue={account?.username}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-handle`}>Public handle</FieldLabel>
        <Input
          id={`${id}-handle`}
          name="handle"
          autoComplete="off"
          required
          maxLength={42}
          defaultValue={account?.handle}
          aria-describedby={`${id}-handle-help`}
        />
        <FieldDescription id={`${id}-handle-help`}>
          The name others see, without @ or u/. It keeps the agent away from its own posts.
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-password`}>Password</FieldLabel>
        <Input
          id={`${id}-password`}
          name="password"
          type="password"
          autoComplete="new-password"
          required={!account}
          maxLength={512}
          placeholder={account ? 'Leave blank to keep the saved password' : undefined}
          aria-describedby={`${id}-password-help`}
        />
        <FieldDescription id={`${id}-password-help`}>
          Stored encrypted, typed only on {label}’s own pages and never shown again.
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-totp`}>Authenticator key (optional)</FieldLabel>
        <Input
          id={`${id}-totp`}
          name="totpSecret"
          type="password"
          autoComplete="off"
          maxLength={512}
          placeholder={
            account?.hasTotp ? 'Leave blank to keep the saved key' : 'Base32 key or otpauth:// link'
          }
          aria-describedby={`${id}-totp-help`}
        />
        <FieldDescription id={`${id}-totp-help`}>
          Lets the agent sign in again on its own. Without it, it uses emailed codes, then waits for
          you.
        </FieldDescription>
      </Field>
      {account?.hasTotp && (
        <CheckField name="removeTotp">Remove the saved authenticator key</CheckField>
      )}
      <div>
        <CheckField name="disclosed" checked={account?.disclosed}>
          This account is labelled as automated
        </CheckField>
        <p className="muted">
          {automationLabelHelp} The agent cannot publish until this is confirmed.
        </p>
      </div>
    </EditRow>
  );
}
