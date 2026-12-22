import type { ReactNode } from 'react';

import Link from 'next/link';

import { ArrowRight, Check } from 'lucide-react';

import { updateEmailMailbox } from '@/actions/email';
import { setAgentLifecycle } from '@/actions/lifecycle';
import { AccessCredentialForms } from '@/app/access-credential-forms';
import { WorkspaceForm } from '@/app/workspace-form';
import { Button } from '@/components/ui/button';
import type { AgentSetup, SetupStepId } from '@/lib/agent-setup';

const titles: Record<SetupStepId, string> = {
  model: 'Connect an AI model',
  brief: 'Write its brief',
  channel: 'Choose where it works',
  try: 'Try it out',
  live: 'Go live',
};

/** The way from a new agent to a working one. Only the next step is open. */
export function AgentSetupPanel({
  agentId,
  agentName,
  setup,
  emailConfigured,
  emailAddress,
  liveBlocker,
}: {
  agentId: string;
  agentName: string;
  setup: AgentSetup;
  emailConfigured: boolean;
  /** The address people can write to, once it has one. */
  emailAddress?: string;
  liveBlocker: string | null;
}) {
  const base = `/agents/${agentId}`;
  const bodies: Record<SetupStepId, ReactNode> = {
    model: (
      <>
        <p>
          {agentName} thinks with a model from OpenRouter. Paste a key from your OpenRouter account
          to switch it on.
        </p>
        <AccessCredentialForms
          agentId={agentId}
          hasAgentCredential={false}
          credentialLabel="OpenRouter API key"
        />
      </>
    ),
    brief: (
      <>
        <p>
          Tell {agentName} what you want achieved and how to go about it. This shapes every reply.
        </p>
        <Button asChild>
          <Link href={`${base}?tab=configure`}>
            Write the brief <ArrowRight size={15} aria-hidden="true" />
          </Link>
        </Button>
      </>
    ),
    channel: (
      <>
        <p>
          Pick at least one place. {agentName} drafts there first. Nothing is sent until you go
          live.
        </p>
        <ul className="setup-channels" role="list">
          <li>
            <div>
              <strong>Email</strong>
              <p className="muted">
                {emailConfigured
                  ? 'Gets its own address and answers what arrives.'
                  : 'Not set up for this workspace. Whoever runs the server needs to connect Resend.'}
              </p>
            </div>
            {emailConfigured && (
              <WorkspaceForm
                action={updateEmailMailbox}
                label="Create email address"
                variant="outline"
              >
                <input type="hidden" name="agentId" value={agentId} />
                <input type="hidden" name="enabled" value="true" />
              </WorkspaceForm>
            )}
          </li>
          <li>
            <div>
              <strong>X</strong>
              <p className="muted">Replies, posts and finds conversations from an X account.</p>
            </div>
            <Button variant="outline" asChild>
              <Link href={`${base}?tab=x-channel`}>Set up X</Link>
            </Button>
          </li>
          <li>
            <div>
              <strong>Browser</strong>
              <p className="muted">Reads and acts on the websites you choose.</p>
            </div>
            <Button variant="outline" asChild>
              <Link href={`${base}?tab=browser-settings`}>Set up browser</Link>
            </Button>
          </li>
        </ul>
      </>
    ),
    try: (
      <>
        <p>
          {liveBlocker?.startsWith('The newest evaluation')
            ? liveBlocker
            : `Give ${agentName} a real example and read what it writes. It needs one finished try on the current brief before it can go live.`}
        </p>
        <Button asChild>
          <Link href={`${base}?tab=playground`}>
            Try it out <ArrowRight size={15} aria-hidden="true" />
          </Link>
        </Button>
      </>
    ),
    live: (
      <>
        <p>
          {agentName} starts sending where you allowed it to, and still asks first where you said
          so. You can pause it at any time.
        </p>
        <WorkspaceForm action={setAgentLifecycle} label="Go live" variant="default">
          <input type="hidden" name="agentId" value={agentId} />
          <input type="hidden" name="lifecycle" value="live" />
        </WorkspaceForm>
      </>
    ),
  };
  return (
    <section className="surface agent-setup" aria-labelledby="agent-setup-heading">
      <div className="panel-heading">
        <h2 id="agent-setup-heading">Get {agentName} working</h2>
        <span className="muted">
          {setup.done} of {setup.steps.length} done
        </span>
      </div>
      <p className="panel-body muted setup-intro">
        {agentName} is in practice until you press Go live, so nothing you do here reaches anyone.
      </p>
      <ol className="setup-steps">
        {setup.steps.map(({ id, done }, index) => {
          const current = id === setup.next;
          return (
            <li key={id} data-done={done} aria-current={current ? 'step' : undefined}>
              <span className="setup-marker" aria-hidden="true">
                {done ? <Check size={14} /> : index + 1}
              </span>
              <div className="setup-step">
                <h3>
                  {titles[id]}
                  {done && <span className="sr-only"> (done)</span>}
                </h3>
                {id === 'channel' && done && emailAddress && (
                  <p className="muted setup-result">{emailAddress}</p>
                )}
                {current && <div className="setup-body">{bodies[id]}</div>}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Keeps the next step in reach while the administrator is elsewhere in the workspace. */
export function AgentSetupStrip({ agentId, setup }: { agentId: string; setup: AgentSetup }) {
  if (!setup.next) return null;
  return (
    <p className="setup-strip">
      <span>
        Setup: {setup.done} of {setup.steps.length} done
      </span>
      <Link href={`/agents/${agentId}?tab=overview`}>
        Next: {titles[setup.next].toLowerCase().replace('ai ', 'AI ')}
        <ArrowRight size={14} aria-hidden="true" />
      </Link>
    </p>
  );
}
