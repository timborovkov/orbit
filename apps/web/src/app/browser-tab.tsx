import Link from 'next/link';

import { setBrowserOpenWebAction } from '@/actions/browser';
import { saveBrowserTaskGrant } from '@/actions/policy';
import { BrowserAccountForm } from '@/app/browser-account-form';
import { BrowserLiveView } from '@/app/browser-live-view';
import { BrowserSiteForm } from '@/app/browser-site-form';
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

const writeModeLabels = {
  read: 'Read-only',
  ask: 'Ask first',
  full: 'Full control',
} as const;

const addedAutomationHelp =
  'Say in the account’s profile that it is an automated account run for its owner, and follow the site’s rules on bots.';

const formatTime = (value: Date) =>
  value.toLocaleString('en-GB', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' }) +
  ' UTC';

export async function BrowserTab({ agentId }: { agentId: string }) {
  const { sites, addedSites, openWeb, steps, liveConfigured, storageReady, browsingEnabled } =
    await getBrowserWorkspace(agentId);
  // An added site can be taken over without an account, so an administrator can sign in by hand.
  const liveSites = [
    ...sites
      .filter(({ account }) => account)
      .map(({ site, label, account }) => ({
        site,
        label,
        challenge: account?.status === 'challenge',
      })),
    ...addedSites.map(({ domain, account }) => ({
      site: domain,
      label: domain,
      challenge: account?.status === 'challenge',
    })),
  ];
  return (
    <section className="access-workbench space-y-6" aria-labelledby="browser-heading">
      <div className="editor-section-heading">
        <h2 id="browser-heading">Browser</h2>
        <p className="muted">
          The agent’s own browser and the sites it may use. Posting on X and Reddit is granted under
          channel permissions in <Link href={`/agents/${agentId}?tab=access`}>Access</Link>; each
          added site has its own write mode.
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

      <WorkspaceForm
        action={setBrowserOpenWebAction}
        label={openWeb ? 'Stop reading the open web' : 'Allow reading the open web'}
      >
        <input type="hidden" name="agentId" value={agentId} />
        <input type="hidden" name="enabled" value={String(!openWeb)} />
        <p>Read any public site · {openWeb ? 'Allowed' : 'Off'}</p>
        <p className="muted">
          Other public pages, without logging in and without writing anything. Their cookies are not
          kept.
        </p>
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

      {addedSites.map((site) => (
        <section
          key={site.domain}
          className="space-y-3"
          aria-labelledby={`browser-${site.domain}-heading`}
        >
          <div className="editor-section-heading">
            <h3 id={`browser-${site.domain}-heading`}>{site.domain}</h3>
            <p className="muted">
              {writeModeLabels[site.writeMode]} · up to {site.writesPerHour} changes an hour
              {site.account
                ? ` · ${statusLabels[site.account.status]}${site.account.disclosed ? '' : ' · Not confirmed as automated'}`
                : ' · No log-in'}
            </p>
          </div>
          {site.account?.statusDetail && <p>{site.account.statusDetail}</p>}
          <BrowserSiteForm agentId={agentId} site={site} />
          <details className="space-y-3">
            <summary>{site.account ? 'Log-in' : 'Add a log-in (optional)'}</summary>
            <BrowserAccountForm
              agentId={agentId}
              site={site.domain}
              label={site.domain}
              automationLabelHelp={addedAutomationHelp}
              account={site.account}
            />
          </details>
        </section>
      ))}

      <section className="space-y-3" aria-labelledby="browser-add-site-heading">
        <div className="editor-section-heading">
          <h3 id="browser-add-site-heading">Add a site</h3>
          <p className="muted">
            Any public site the agent should use. Log-ins are typed only on the site’s own pages.
          </p>
        </div>
        <BrowserSiteForm agentId={agentId} />
      </section>

      <section className="space-y-3" aria-labelledby="browser-live-heading">
        <div className="editor-section-heading">
          <h3 id="browser-live-heading">Live view</h3>
          <p className="muted">
            Watch the agent work. Take over to solve a site’s check or sign in by hand; handing back
            saves the sign-in for the agent.
          </p>
        </div>
        {liveConfigured && liveSites.length ? (
          <BrowserLiveView agentId={agentId} sites={liveSites} />
        ) : (
          <p className="muted">
            {liveSites.length
              ? 'Live view needs WORKER_INTERNAL_URL on the web service and BROWSER_LIVE_PORT on the worker.'
              : 'Add an account or a site to use the browser.'}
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
