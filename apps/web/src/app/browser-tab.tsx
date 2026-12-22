import Link from 'next/link';

import { BrowserLiveView } from '@/app/browser-live-view';
import { formatBrowserTime } from '@/app/browser-time';
import { ExternalLink } from '@/components/external-link';
import { getBrowserWorkspace } from '@/lib/server/browser-queries';

const purposeLabels: Record<string, string> = {
  task: 'Browsing',
  submit: 'Approved action',
  login: 'Sign-in',
  takeover: 'Takeover',
};

/** What the agent's browser is doing and did. Its sites are set up in BrowserSettings. */
export async function BrowserTab({ agentId }: { agentId: string }) {
  const {
    sites,
    addedSites,
    steps,
    waiting,
    signInFailed,
    signInPaused,
    refusals,
    liveConfigured,
    storageReady,
    browsingEnabled,
  } = await getBrowserWorkspace(agentId);
  const settingsHref = `/agents/${agentId}?tab=browser-settings`;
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
    <div className="browser-workbench" aria-labelledby="browser-heading">
      <div className="editor-section-heading">
        <h2 id="browser-heading">Browser</h2>
        <p className="muted">
          Watch the agent’s own browser and see what it did.{' '}
          <Link className="person-source-link" href={settingsHref}>
            Browser settings
          </Link>
        </p>
      </div>

      {!browsingEnabled && (
        <p className="browser-notice" role="status">
          Browsing is off, so the agent cannot use its browser.{' '}
          <Link href={settingsHref}>Turn it on in Channels</Link>.
        </p>
      )}

      {waiting.length > 0 && (
        <p className="browser-notice" role="status">
          {waiting.join(' and ')} {waiting.length > 1 ? 'are' : 'is'} waiting for a human check.
          Take over in Live view to finish signing in.
        </p>
      )}

      {signInFailed.length > 0 && (
        <p className="browser-notice" role="status">
          The agent could not sign in to {signInFailed.join(' and ')}.{' '}
          <Link href={settingsHref}>Check the log-in in Channels</Link>.
        </p>
      )}
      {signInPaused.length > 0 && (
        <p className="browser-notice" role="status">
          Signing in to {signInPaused.join(' and ')} did not work, so the agent has stopped trying.{' '}
          <Link href={settingsHref}>Check the log-in and enter the password again</Link>, or take
          over in Live view and sign in yourself.
        </p>
      )}
      {refusals.map((refusal) => (
        <p key={refusal} className="browser-notice" role="status">
          {refusal}
        </p>
      ))}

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
                <span className="browser-step-time">{formatBrowserTime(step.createdAt)}</span>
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
