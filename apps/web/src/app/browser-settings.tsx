import Link from 'next/link';

import { ChevronDown, Globe, Plus } from 'lucide-react';

import { setBrowserOpenWebAction } from '@/actions/browser';
import { saveBrowserTaskGrant, saveChannelGrant } from '@/actions/policy';
import { BrowserAccountForm } from '@/app/browser-account-form';
import { BrowserSiteForm } from '@/app/browser-site-form';
import { formatBrowserTime } from '@/app/browser-time';
import { PriceBadge } from '@/app/price-badge';
import { SettingSwitch } from '@/app/setting-switch';
import { getBrowserWorkspace } from '@/lib/server/browser-queries';
import { toolPrice } from '@/lib/tool-prices';

type AccountStatus = 'unknown' | 'active' | 'needs_login' | 'rejected' | 'challenge' | 'failed';

const statusLabels: Record<AccountStatus, string> = {
  unknown: 'Not checked yet',
  active: 'Signed in',
  needs_login: 'Sign-in failed',
  rejected: 'Log-in paused',
  challenge: 'Needs you',
  failed: 'Browser refused',
};

const statusTones: Record<AccountStatus, 'ok' | 'attention' | 'quiet'> = {
  unknown: 'quiet',
  active: 'ok',
  needs_login: 'attention',
  rejected: 'attention',
  challenge: 'attention',
  failed: 'attention',
};

const writeModeLabels = {
  read: 'Read-only',
  ask: 'Ask first',
  full: 'Full control',
} as const;

const addedAutomationHelp =
  'Say in the account’s profile that it is an automated account run for its owner, and follow the site’s rules on bots.';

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

/** Which sites the agent's browser may use and what it may change there. */
export async function BrowserSettings({ agentId }: { agentId: string }) {
  const { sites, addedSites, openWeb, waiting, browsingEnabled, actingEnabled } =
    await getBrowserWorkspace(agentId);

  return (
    <div className="browser-workbench" aria-labelledby="browser-settings-heading">
      <div className="editor-section-heading">
        <h2 id="browser-settings-heading">Browser</h2>
        <p className="muted">
          The agent has its own browser. Choose where it goes and what it may do there.{' '}
          <Link className="person-source-link" href={`/agents/${agentId}?tab=browser`}>
            Watch it work in Activity
          </Link>
        </p>
      </div>

      {waiting.length > 0 && (
        <p className="browser-notice" role="status">
          {waiting.join(' and ')} {waiting.length > 1 ? 'are' : 'is'} waiting for a human check.{' '}
          <Link href={`/agents/${agentId}?tab=browser`}>Take over in Live view</Link> to finish
          signing in.
        </p>
      )}

      <div className="setting-list">
        <SettingSwitch
          action={saveBrowserTaskGrant}
          fields={{ agentId }}
          enabled={browsingEnabled}
          title="Use a browser"
          description="Opens the sites below, logs in where you gave it an account, and works there."
          badge={<PriceBadge price={toolPrice('browser.task')} />}
        />
        <SettingSwitch
          action={setBrowserOpenWebAction}
          fields={{ agentId }}
          enabled={openWeb}
          title="Read any public page"
          description="It never logs in or changes anything there, and keeps no cookies."
          badge={<PriceBadge price={toolPrice('browser.task')} />}
        />
        <SettingSwitch
          action={saveChannelGrant}
          fields={{ agentId, type: 'browser.submit' }}
          enabled={actingEnabled}
          title="Post on X and Reddit"
          description="It may publish there from its own browser, after the usual checks."
          badge={<PriceBadge price={toolPrice('browser.submit')} />}
        />
      </div>

      <section className="browser-section" aria-labelledby="browser-sites-heading">
        <div className="browser-section-heading">
          <h3 id="browser-sites-heading">Sites</h3>
          <p className="muted">
            Add the sites it works on. For each one you decide what it may change.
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
                      {account.checkedAt
                        ? ` · checked ${formatBrowserTime(account.checkedAt)}`
                        : ''}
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
                              ? ` · checked ${formatBrowserTime(site.account.checkedAt)}`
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
            <details>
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
    </div>
  );
}
