import Link from 'next/link';

import { saveBrowserTaskGrant } from '@/actions/policy';
import { BrowserAccountForm } from '@/app/browser-account-form';
import { BrowserLiveView } from '@/app/browser-live-view';
import { WorkspaceForm } from '@/app/workspace-form';
import { ExternalLink } from '@/components/external-link';
import { getBrowserWorkspace } from '@/lib/server/browser-queries';

const statusLabels = {
  unknown: 'Not checked yet',
  active: 'Signed in',
  needs_login: 'Sign-in failed',
  challenge: 'Waiting for an administrator',
  failed: 'Failed',
} as const;

const formatTime = (value: Date) =>
  value.toLocaleString('en-GB', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' }) +
  ' UTC';

export async function BrowserTab({ agentId }: { agentId: string }) {
  const { sites, steps, liveConfigured, storageReady, browsingEnabled } =
    await getBrowserWorkspace(agentId);
  const withAccounts = sites.filter(({ account }) => account);
  return (
    <section className="access-workbench space-y-6" aria-labelledby="browser-heading">
      <div className="editor-section-heading">
        <h2 id="browser-heading">Browser</h2>
        <p className="muted">
          The agent’s own accounts, used in a private browser. Posting through the browser is
          granted per site under channel permissions in{' '}
          <Link href={`/agents/${agentId}?tab=access`}>Access</Link>.
        </p>
      </div>

      <WorkspaceForm
        action={saveBrowserTaskGrant}
        label={browsingEnabled ? 'Disable browsing' : 'Enable browsing'}
      >
        <input type="hidden" name="agentId" value={agentId} />
        <input type="hidden" name="enabled" value={String(!browsingEnabled)} />
        <p>Read and browse signed-in sites · {browsingEnabled ? 'Enabled' : 'Disabled'}</p>
      </WorkspaceForm>

      {sites.map(({ site, label, automationLabelHelp, account }) => (
        <section key={site} className="space-y-3" aria-labelledby={`browser-${site}-heading`}>
          <div className="editor-section-heading">
            <h3 id={`browser-${site}-heading`}>{label}</h3>
            {account && (
              <p className="muted">
                {statusLabels[account.status]}
                {account.checkedAt ? ` · checked ${formatTime(account.checkedAt)}` : ''}
                {account.disclosed ? '' : ' · Not confirmed as automated'}
              </p>
            )}
          </div>
          {account?.statusDetail && <p>{account.statusDetail}</p>}
          <BrowserAccountForm
            agentId={agentId}
            site={site}
            label={label}
            automationLabelHelp={automationLabelHelp}
            account={account}
          />
        </section>
      ))}

      <section className="space-y-3" aria-labelledby="browser-live-heading">
        <div className="editor-section-heading">
          <h3 id="browser-live-heading">Live view</h3>
          <p className="muted">
            Watch the agent work. Take over to solve a site’s check or sign in by hand; handing back
            saves the sign-in for the agent.
          </p>
        </div>
        {liveConfigured && withAccounts.length ? (
          <BrowserLiveView
            agentId={agentId}
            sites={withAccounts.map(({ site, label, account }) => ({
              site,
              label,
              challenge: account?.status === 'challenge',
            }))}
          />
        ) : (
          <p className="muted">
            {withAccounts.length
              ? 'Live view needs WORKER_INTERNAL_URL on the web service and BROWSER_LIVE_PORT on the worker.'
              : 'Add an account to use the browser.'}
          </p>
        )}
      </section>

      <section className="space-y-3" aria-labelledby="browser-steps-heading">
        <div className="editor-section-heading">
          <h3 id="browser-steps-heading">Recent steps</h3>
          <p className="muted">
            {storageReady
              ? 'Screenshots are kept for 14 days.'
              : 'Object storage is not configured, so steps have no screenshots.'}
          </p>
        </div>
        {steps.length ? (
          <ol className="policy-records">
            {steps.map((step) => (
              <li key={step.id}>
                <strong>{step.action}</strong>
                <p>
                  {step.site} · {step.purpose} · step {step.step} ·{' '}
                  <span className="font-mono">{formatTime(step.createdAt)}</span>
                </p>
                <p className="flex flex-wrap gap-3">
                  {step.url && (
                    <ExternalLink className="person-source-link" href={step.url}>
                      Page
                    </ExternalLink>
                  )}
                  {step.hasScreenshot && (
                    <a
                      className="person-source-link"
                      href={`/api/agents/${agentId}/browser/steps/${step.id}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Screenshot
                    </a>
                  )}
                  {step.runId && (
                    <Link
                      className="person-source-link"
                      href={`/agents/${agentId}?tab=history&run=${step.runId}`}
                    >
                      Run
                    </Link>
                  )}
                </p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted">No browser work yet.</p>
        )}
      </section>
    </section>
  );
}
