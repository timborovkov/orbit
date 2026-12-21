import Link from 'next/link';

import { ChevronDown, Globe, Plus } from 'lucide-react';

import { setBrowserOpenWebAction } from '@/actions/browser';
import { saveBrowserTaskGrant } from '@/actions/policy';
import { BrowserAccountForm } from '@/app/browser-account-form';
import { BrowserLiveView } from '@/app/browser-live-view';
import { BrowserSiteForm } from '@/app/browser-site-form';
import { WorkspaceForm } from '@/app/workspace-form';
import { ExternalLink } from '@/components/external-link';
import { getBrowserWorkspace } from '@/lib/server/browser-queries';

type AccountStatus = 'unknown' | 'active' | 'needs_login' | 'challenge' | 'failed';

const statusLabels: Record<AccountStatus, string> = {
  unknown: 'Not checked yet',
  active: 'Signed in',
  needs_login: 'Sign-in failed',
  challenge: 'Needs you',
  failed: 'Failed',
};

const statusTones: Record<AccountStatus, 'ok' | 'attention' | 'quiet'> = {
  unknown: 'quiet',
  active: 'ok',
  needs_login: 'attention',
  challenge: 'attention',
  failed: 'attention',
};

const writeModeLabels = {
  read: 'Read-only',
  ask: 'Ask first',
  full: 'Full control',
} as const;

const purposeLabels: Record<string, string> = {
  task: 'Browsing',
  submit: 'Approved action',
  login: 'Sign-in',
  takeover: 'Takeover',
};

const addedAutomationHelp =
  'Say in the account’s profile that it is an automated account run for its owner, and follow the site’s rules on bots.';

const formatTime = (value: Date) =>
  value.toLocaleString('en-GB', { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' }) +
  ' UTC';

/** The site's own words when it gave any, without a closing stop so “· checked …” can follow. */
const accountStatus = (account: { status: AccountStatus; statusDetail: string | null }) =>
  (account.statusDetail ?? statusLabels[account.status]).replace(/\.$/, '');

function AccountState({
  account,
}: {
  account: { status: AccountStatus; disclosed: boolean } | undefined;
}) {
  if (!account) return <span className="state-label">No log-in</span>;
  return (
    <>
      <span className="state-label" data-tone={statusTones[account.status]}>
        {statusLabels[account.status]}
      </span>
      {!account.disclosed && (
        <span className="state-label" data-tone="attention">
          Not labelled as automated
        </span>
      )}
    </>
  );
}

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
  const waiting = [
    ...sites.filter(({ account }) => account?.status === 'challenge').map(({ label }) => label),
    ...addedSites
      .filter(({ account }) => account?.status === 'challenge')
      .map(({ domain }) => domain),
  ];

  return (
    <div className="browser-workbench" aria-labelledby="browser-heading">
      <div className="editor-section-heading">
        <h2 id="browser-heading">Browser</h2>
        <p className="muted">
          The agent’s own browser: which sites it may use, what it may change there, and what it
          did.
        </p>
      </div>

      {waiting.length > 0 && (
        <p className="browser-notice" role="status">
          {waiting.join(' and ')} {waiting.length > 1 ? 'are' : 'is'} waiting for a human check.{' '}
          <a href="#browser-live-heading">Take over in Live view</a> to finish signing in.
        </p>
      )}

      <section className="browser-panel" aria-labelledby="browser-access-heading">
        <h3 id="browser-access-heading" className="browser-panel-title">
          Access
        </h3>
        <div className="browser-setting">
          <WorkspaceForm
            action={saveBrowserTaskGrant}
            label={browsingEnabled ? 'Turn off' : 'Turn on'}
          >
            <input type="hidden" name="agentId" value={agentId} />
            <input type="hidden" name="enabled" value={String(!browsingEnabled)} />
            <div className="browser-setting-text">
              <p>
                <strong>Browsing</strong>
                <span className="state-label" data-tone={browsingEnabled ? 'ok' : 'quiet'}>
                  {browsingEnabled ? 'On' : 'Off'}
                </span>
              </p>
              <p className="muted">The agent may open the sites below in its own browser.</p>
            </div>
          </WorkspaceForm>
        </div>
        <div className="browser-setting">
          <WorkspaceForm action={setBrowserOpenWebAction} label={openWeb ? 'Turn off' : 'Turn on'}>
            <input type="hidden" name="agentId" value={agentId} />
            <input type="hidden" name="enabled" value={String(!openWeb)} />
            <div className="browser-setting-text">
              <p>
                <strong>Read the open web</strong>
                <span className="state-label" data-tone={openWeb ? 'ok' : 'quiet'}>
                  {openWeb ? 'On' : 'Off'}
                </span>
              </p>
              <p className="muted">
                Any other public page. It never logs in or changes anything there, and keeps no
                cookies.
              </p>
            </div>
          </WorkspaceForm>
        </div>
      </section>

      <section className="browser-section" aria-labelledby="browser-sites-heading">
        <div className="browser-section-heading">
          <h3 id="browser-sites-heading">Sites</h3>
          <p className="muted">
            Posting on X and Reddit is granted under channel permissions in{' '}
            <Link href={`/agents/${agentId}?tab=access`}>Access</Link>. Other sites follow their own
            mode.
          </p>
        </div>
        <div className="routine-list browser-sites">
          {sites.map(({ site, label, automationLabelHelp, account }) => (
            <section
              key={site}
              className="routine-card"
              aria-labelledby={`browser-${site}-heading`}
            >
              <details open={account?.status === 'challenge' || undefined}>
                <summary className="routine-heading browser-site-summary">
                  <span className="browser-site-mark" aria-hidden="true">
                    {label.slice(0, 1)}
                  </span>
                  <span className="browser-site-name">
                    <h4 id={`browser-${site}-heading`}>{label}</h4>
                    <span className="muted">
                      {account ? `@${account.handle}` : 'Built in · not set up'}
                    </span>
                  </span>
                  <span className="browser-site-states">
                    <AccountState account={account} />
                  </span>
                  <ChevronDown size={16} aria-hidden="true" />
                </summary>
                <div className="browser-site-body">
                  {account && (
                    <p className="muted browser-site-status">
                      {accountStatus(account)}
                      {account.checkedAt ? ` · checked ${formatTime(account.checkedAt)}` : ''}
                    </p>
                  )}
                  <BrowserAccountForm
                    agentId={agentId}
                    site={site}
                    label={label}
                    automationLabelHelp={automationLabelHelp}
                    account={account}
                  />
                </div>
              </details>
            </section>
          ))}

          {addedSites.map((site) => (
            <section
              key={site.domain}
              className="routine-card"
              aria-labelledby={`browser-${site.domain}-heading`}
            >
              <details open={site.account?.status === 'challenge' || undefined}>
                <summary className="routine-heading browser-site-summary">
                  <span className="browser-site-mark" aria-hidden="true">
                    <Globe size={15} />
                  </span>
                  <span className="browser-site-name">
                    <h4 id={`browser-${site.domain}-heading`}>{site.domain}</h4>
                    <span className="muted">
                      {writeModeLabels[site.writeMode]}
                      {site.writeMode === 'read' ? '' : ` · up to ${site.writesPerHour} an hour`}
                    </span>
                  </span>
                  <span className="browser-site-states">
                    <AccountState account={site.account} />
                  </span>
                  <ChevronDown size={16} aria-hidden="true" />
                </summary>
                <div className="browser-site-body">
                  <BrowserSiteForm agentId={agentId} site={site} />
                  <div className="browser-site-login">
                    <h5>Log-in</h5>
                    <p className="muted">
                      {site.account
                        ? `${accountStatus(site.account)}${
                            site.account.checkedAt
                              ? ` · checked ${formatTime(site.account.checkedAt)}`
                              : ''
                          }`
                        : 'Optional. Most sites can be read without one.'}
                    </p>
                    <BrowserAccountForm
                      agentId={agentId}
                      site={site.domain}
                      label={site.domain}
                      automationLabelHelp={addedAutomationHelp}
                      account={site.account}
                    />
                  </div>
                </div>
              </details>
            </section>
          ))}

          <section className="routine-card" aria-labelledby="browser-add-site-heading">
            <details open={addedSites.length === 0 || undefined}>
              <summary className="routine-heading browser-site-summary">
                <span className="browser-site-mark" aria-hidden="true">
                  <Plus size={15} />
                </span>
                <span className="browser-site-name">
                  <h4 id="browser-add-site-heading">Add a site</h4>
                  <span className="muted">Any public site the agent should use</span>
                </span>
                <ChevronDown size={16} aria-hidden="true" />
              </summary>
              <div className="browser-site-body">
                <BrowserSiteForm agentId={agentId} />
              </div>
            </details>
          </section>
        </div>
      </section>

      <section className="browser-panel" aria-labelledby="browser-live-heading">
        <div className="browser-panel-heading">
          <h3 id="browser-live-heading" className="browser-panel-title">
            Live view
          </h3>
          <p className="muted">
            Watch the agent work, or take over to pass a site’s check or sign in by hand.
          </p>
        </div>
        <div className="browser-panel-body">
          {liveConfigured && liveSites.length ? (
            <BrowserLiveView agentId={agentId} sites={liveSites} />
          ) : (
            <p className="muted">
              {liveSites.length
                ? 'Live view needs WORKER_INTERNAL_URL on the web service and BROWSER_LIVE_PORT on the worker.'
                : 'Add a log-in or a site to use the browser.'}
            </p>
          )}
        </div>
      </section>

      <section className="browser-panel" aria-labelledby="browser-steps-heading">
        <div className="browser-panel-heading">
          <h3 id="browser-steps-heading" className="browser-panel-title">
            Recent steps
          </h3>
          <p className="muted">
            {storageReady
              ? 'Screenshots are kept for 14 days.'
              : 'Object storage is not configured, so steps have no screenshots.'}
          </p>
        </div>
        {steps.length ? (
          <ol className="browser-steps">
            {steps.map((step) => (
              <li key={step.id}>
                <span className="browser-step-time">{formatTime(step.createdAt)}</span>
                <span className="browser-step-what">
                  <strong>{step.action}</strong>
                  <span className="muted">
                    {step.site} · {purposeLabels[step.purpose] ?? step.purpose} · step {step.step}
                  </span>
                </span>
                <span className="browser-step-links">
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
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted browser-panel-body">No browser work yet.</p>
        )}
      </section>
    </div>
  );
}
