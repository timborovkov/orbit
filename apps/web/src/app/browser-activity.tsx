import Link from 'next/link';

import { Globe } from 'lucide-react';

import { BrowserLiveView } from '@/app/browser-live-view';
import { Clock, Moment } from '@/app/moment';
import { EmptyState } from '@/components/empty-state';
import { ExternalLink } from '@/components/external-link';
import { Group } from '@/components/group';
import { agentLinks } from '@/lib/agent-links';
import { getBrowserWorkspace } from '@/lib/server/browser-queries';

type Workspace = Awaited<ReturnType<typeof getBrowserWorkspace>>;

const purposes: Record<string, string> = {
  task: 'Looked around on',
  submit: 'Carried out an approved action on',
  login: 'Signed in to',
  takeover: 'Somebody took over on',
};

/** What the agent's own browser is doing and did. Its sites are set up in Abilities. */
export async function BrowserActivity({ agentId }: { agentId: string }) {
  const workspace = await getBrowserWorkspace(agentId);
  const { sites, addedSites, steps, liveConfigured, storageReady } = workspace;
  // An added site can be taken over without an account, so somebody can sign in by hand.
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
  const labels = new Map(liveSites.map(({ site, label }) => [site, label]));
  const visits = [...Map.groupBy(steps, (step) => step.sessionId ?? step.id).values()];
  const now = new Date().toISOString();
  return (
    <Clock now={now}>
      <BrowserNotices agentId={agentId} workspace={workspace} />
      {liveSites.length > 0 && (
        <Group title="Live view">
          <div className="group-block">
            {liveConfigured ? (
              <BrowserLiveView agentId={agentId} sites={liveSites} />
            ) : (
              <>
                <p className="muted">Live view is not set up on this server.</p>
                <details className="feed-details">
                  <summary>Details</summary>
                  <p className="muted">
                    It needs WORKER_INTERNAL_URL on the web service and BROWSER_LIVE_PORT on the
                    worker.
                  </p>
                </details>
              </>
            )}
          </div>
        </Group>
      )}
      <Group
        title="What it did there"
        description={
          visits.length > 0 &&
          (storageReady
            ? 'Screenshots are kept for 14 days.'
            : 'There are no screenshots: this server has nowhere to keep them.')
        }
      >
        {visits.length > 0 ? (
          <ul role="list" className="feed-list">
            {visits.map((visit) => (
              <li key={visit[0].id}>
                <Visit agentId={agentId} steps={visit} labels={labels} />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState>It has not used its browser yet.</EmptyState>
        )}
      </Group>
    </Clock>
  );
}

function BrowserNotices({ agentId, workspace }: { agentId: string; workspace: Workspace }) {
  const { browsingEnabled, waiting, signInFailed, signInPaused, refusals } = workspace;
  const settings = agentLinks.abilities(agentId, 'browser');
  return (
    <>
      {!browsingEnabled && (
        <p className="browser-notice" role="status">
          Its browser is off. <Link href={settings}>Turn it on in Abilities</Link>
        </p>
      )}
      {waiting.length > 0 && (
        <p className="browser-notice" role="status">
          {waiting.join(' and ')} {waiting.length > 1 ? 'want' : 'wants'} to see a person. Take over
          below to finish signing in.
        </p>
      )}
      {signInFailed.length > 0 && (
        <p className="browser-notice" role="status">
          It could not sign in to {signInFailed.join(' and ')}.{' '}
          <Link href={settings}>Check the log-in</Link>
        </p>
      )}
      {signInPaused.length > 0 && (
        <p className="browser-notice" role="status">
          Signing in to {signInPaused.join(' and ')} did not work, so it has stopped trying.{' '}
          <Link href={settings}>Enter the password again</Link>, or take over below and sign in
          yourself.
        </p>
      )}
      {refusals.map((refusal) => (
        <p key={refusal} className="browser-notice" role="status">
          {refusal}
        </p>
      ))}
    </>
  );
}

/** One session of the browser, whose steps are read oldest first. */
function Visit({
  agentId,
  steps,
  labels,
}: {
  agentId: string;
  steps: Workspace['steps'];
  labels: ReadonlyMap<string, string>;
}) {
  const [last] = steps;
  return (
    <details className="feed-item">
      <summary>
        <Globe size={16} aria-hidden="true" />
        <span className="feed-line">
          <span className="feed-title">
            {purposes[last.purpose] ?? 'Worked on'}{' '}
            {last.site === 'web' ? 'the web' : (labels.get(last.site) ?? last.site)}
          </span>
          <span className="feed-text">{last.action}</span>
        </span>
        <span className="feed-when">
          <Moment at={last.createdAt.toISOString()} />
        </span>
      </summary>
      <div className="feed-open">
        <ol className="browser-steps">
          {steps.toReversed().map((step) => (
            <li key={step.id}>
              <span>{step.action}</span>
              <span className="feed-links">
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
              </span>
            </li>
          ))}
        </ol>
        {last.runId && (
          <p>
            <Link className="person-source-link" href={agentLinks.run(agentId, last.runId)}>
              See the work it was for
            </Link>
          </p>
        )}
      </div>
    </details>
  );
}
