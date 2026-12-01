import Link from 'next/link';

import { ArrowUpRight, Check, Inbox, KeyRound, ListChecks } from 'lucide-react';

import { updateEmailMailbox } from '@/actions/email';
import { AccessCredentialForms } from '@/app/access-credential-forms';
import { WorkspaceForm } from '@/app/workspace-form';
import type { LifecycleState } from '@/lib/lifecycle';
import type { OpenRouterKeySource } from '@/lib/runtime/openrouter-key';

export function AgentSetupGuide({
  agentId,
  agentName,
  keySource,
  emailConfigured,
  mailbox,
  queryCount,
  pollingPaused,
  lifecycle,
  globalPaused,
  latestRun,
}: {
  agentId: string;
  agentName: string;
  keySource: OpenRouterKeySource;
  emailConfigured: boolean;
  mailbox?: { enabled: boolean; address: string };
  queryCount: number;
  pollingPaused: boolean;
  lifecycle: LifecycleState;
  globalPaused: boolean;
  latestRun?: { id: string; title: string; status: string };
}) {
  const base = `/agents/${agentId}`;
  const address = mailbox?.enabled ? mailbox.address : undefined;
  return (
    <section className="setup-guide" aria-labelledby="setup-guide-title">
      <header>
        <h2 id="setup-guide-title">Set up {agentName}</h2>
        <p>
          Connect a model and choose what starts a run. Orbit’s worker picks up new work
          automatically.
        </p>
      </header>
      <ol className="setup-steps">
        <li>
          <span className="setup-step-icon">
            <KeyRound aria-hidden="true" size={18} />
          </span>
          <div>
            <h3>Connect a model</h3>
            {keySource === 'none' ? (
              <>
                <p>
                  Add an OpenRouter key so the agent can evaluate incoming work and draft a
                  response.
                </p>
                <AccessCredentialForms
                  agentId={agentId}
                  hasAgentCredential={false}
                  credentialLabel="OpenRouter key for setup"
                />
              </>
            ) : (
              <p className="setup-saved">
                <Check aria-hidden="true" size={16} />
                {keySource === 'agent' ? 'Agent key saved' : 'Using the workspace OpenRouter key'}
              </p>
            )}
          </div>
        </li>
        <li>
          <span className="setup-step-icon">
            <Inbox aria-hidden="true" size={18} />
          </span>
          <div>
            <h3>Choose what starts a run</h3>
            {address ? (
              <>
                <p>Send a question to this inbox to start an email run.</p>
                <p className="setup-address">{address}</p>
              </>
            ) : emailConfigured ? (
              <>
                <p>Give {agentName} an inbox. Each incoming email can start a run.</p>
                <WorkspaceForm
                  action={updateEmailMailbox}
                  variant="default"
                  label="Create agent inbox"
                >
                  <input type="hidden" name="agentId" value={agentId} />
                  <input type="hidden" name="enabled" value="true" />
                </WorkspaceForm>
              </>
            ) : (
              <p>
                To receive email, ask your workspace administrator to connect Resend receiving. You
                can also use X search.
              </p>
            )}
            <p>
              <Link href={base + '?tab=configure&config=discovery'}>
                {queryCount
                  ? `Manage X search · ${queryCount} saved ${queryCount === 1 ? 'query' : 'queries'}${pollingPaused ? ' · paused' : ''}`
                  : 'Set up X search'}{' '}
                <ArrowUpRight aria-hidden="true" size={14} />
              </Link>
            </p>
          </div>
        </li>
        <li>
          <span className="setup-step-icon">
            <ListChecks aria-hidden="true" size={18} />
          </span>
          <div>
            <h3>Review an automatic run</h3>
            {latestRun ? (
              <p>
                Latest channel run · {latestRun.status}
                <br />
                <Link href={base + '?run=' + latestRun.id}>
                  {latestRun.title} <ArrowUpRight aria-hidden="true" size={14} />
                </Link>
              </p>
            ) : (
              <p>
                After a message arrives or a search finds a relevant post, open History to see the
                input, decision and outcome.
              </p>
            )}
            <div className="setup-links">
              <Link href={base + '?tab=history'}>Open History</Link>
              <Link href={base + '?tab=playground'}>Try a sample in Playground</Link>
            </div>
          </div>
        </li>
      </ol>
      <OperatingMode base={base} lifecycle={lifecycle} globalPaused={globalPaused} />
    </section>
  );
}

function OperatingMode({
  base,
  lifecycle,
  globalPaused,
}: {
  base: string;
  lifecycle: LifecycleState;
  globalPaused: boolean;
}) {
  const active = lifecycle === 'shadow' || lifecycle === 'live';
  return (
    <footer>
      <strong>
        {active
          ? lifecycle === 'shadow'
            ? 'Shadow mode'
            : 'Live mode'
          : 'Background work is paused'}
      </strong>
      <p>
        {lifecycle === 'shadow'
          ? 'The agent can process real events and prepare drafts. External sends stay off.'
          : lifecycle === 'live'
            ? 'The agent can take actions allowed by its channel permissions and approval rules.'
            : 'Choose Shadow or Live to accept new work.'}
        {lifecycle === 'live' &&
          globalPaused &&
          ' The workspace-wide pause currently blocks outbound actions.'}
      </p>
      <Link href={base + '?tab=access&access=lifecycle'}>Review operating mode</Link>
    </footer>
  );
}
