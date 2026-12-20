import Link from 'next/link';

import { ArrowLeft, ArrowRight, Check, FlaskConical, Inbox, KeyRound } from 'lucide-react';

import { updateEmailMailbox } from '@/actions/email';
import { AccessCredentialForms } from '@/app/access-credential-forms';
import { WorkspaceForm } from '@/app/workspace-form';
import { Button } from '@/components/ui/button';
import type { OpenRouterKeySource } from '@/lib/runtime/openrouter-key';

const steps = [
  { id: 'model', label: 'Model connection', icon: KeyRound },
  { id: 'inbox', label: 'Email inbox', icon: Inbox },
  { id: 'finish', label: 'First run', icon: FlaskConical },
] as const;

export function AgentOnboarding({
  agentId,
  name,
  step,
  keySource,
  mailbox,
  emailConfigured,
}: {
  agentId: string;
  name: string;
  step: (typeof steps)[number]['id'];
  keySource: OpenRouterKeySource;
  mailbox?: { enabled: boolean; address: string } | null;
  emailConfigured: boolean;
}) {
  const base = `/agents/${agentId}`;
  const index = steps.findIndex((item) => item.id === step);
  const Icon = steps[index].icon;
  return (
    <main id="main" tabIndex={-1} className="workspace-main onboarding">
      <header className="onboarding-header">
        <div>
          <p className="field-hint">New agent</p>
          <h1>{name}</h1>
        </div>
        <Button variant="ghost" asChild>
          <Link replace href={base + '?tab=configure'}>
            Skip onboarding
          </Link>
        </Button>
      </header>
      <ol className="onboarding-progress" aria-label="Onboarding progress">
        {steps.map((item, i) => (
          <li key={item.id} aria-current={i === index ? 'step' : undefined}>
            <span>{i + 1}</span>
            {item.label}
          </li>
        ))}
      </ol>
      <section className="onboarding-panel" aria-labelledby="onboarding-title">
        <div className="onboarding-body">
          <Icon className="onboarding-icon" aria-hidden="true" />
          <h2 id="onboarding-title">
            {step === 'model'
              ? 'Connect a model'
              : step === 'inbox'
                ? 'Give your agent an inbox'
                : keySource === 'none'
                  ? 'Your workspace is ready'
                  : 'Try a first run'}
          </h2>
          {step === 'model' && (
            <>
              <p>
                OpenRouter powers {name}’s reasoning and drafts. You can change the connection later
                in Access.
              </p>
              {keySource === 'none' ? (
                <AccessCredentialForms
                  agentId={agentId}
                  hasAgentCredential={false}
                  credentialLabel="OpenRouter API key"
                />
              ) : (
                <div className="onboarding-result">
                  <Check aria-hidden="true" />
                  {keySource === 'agent' ? 'Agent key saved' : 'Using the workspace OpenRouter key'}
                </div>
              )}
            </>
          )}
          {step === 'inbox' && (
            <>
              <p>
                An incoming email can start a run for {name}. You can also try the agent manually in
                Playground.
              </p>
              {mailbox?.enabled ? (
                <div className="onboarding-result">
                  <Check aria-hidden="true" />
                  {mailbox.address}
                </div>
              ) : emailConfigured ? (
                <WorkspaceForm action={updateEmailMailbox} label="Create agent inbox">
                  <input type="hidden" name="agentId" value={agentId} />
                  <input type="hidden" name="enabled" value="true" />
                </WorkspaceForm>
              ) : (
                <p className="onboarding-note">
                  Email receiving is unavailable until Resend is connected for this workspace.
                </p>
              )}
            </>
          )}
          {step === 'finish' && <OnboardingSummary keySource={keySource} mailbox={mailbox} />}
        </div>
        <OnboardingNavigation
          base={base}
          index={index}
          keySource={keySource}
          hasInbox={Boolean(mailbox?.enabled)}
        />
      </section>
    </main>
  );
}

function OnboardingSummary({
  keySource,
  mailbox,
}: {
  keySource: OpenRouterKeySource;
  mailbox?: { enabled: boolean; address: string } | null;
}) {
  return (
    <>
      <p>
        {keySource === 'none'
          ? 'Add a model key when you’re ready to try a prompt. Your configuration is available now.'
          : 'Open Playground, give the agent a real example, and review its draft before enabling live work.'}
      </p>
      <dl className="onboarding-summary">
        <div>
          <dt>Model connection</dt>
          <dd>
            {keySource === 'environment'
              ? 'Workspace key'
              : keySource === 'agent'
                ? 'Agent key'
                : 'Set up later'}
          </dd>
        </div>
        <div>
          <dt>Email inbox</dt>
          <dd>{mailbox?.enabled ? mailbox.address : 'Off'}</dd>
        </div>
      </dl>
    </>
  );
}

function OnboardingNavigation({
  base,
  index,
  keySource,
  hasInbox,
}: {
  base: string;
  index: number;
  keySource: OpenRouterKeySource;
  hasInbox: boolean;
}) {
  const previous = steps[index - 1];
  const next = steps[index + 1];
  const step = steps[index].id;
  return (
    <footer className="onboarding-footer">
      {previous && (
        <Button asChild variant="ghost">
          <Link replace href={base + '?onboarding=' + previous.id}>
            <ArrowLeft size={15} aria-hidden="true" /> Back
          </Link>
        </Button>
      )}
      {next ? (
        <Button asChild>
          <Link replace href={base + '?onboarding=' + next.id}>
            {step === 'model' && keySource === 'none'
              ? 'Continue without a key'
              : step === 'inbox' && !hasInbox
                ? 'Continue without email'
                : 'Continue'}{' '}
            <ArrowRight size={15} aria-hidden="true" />
          </Link>
        </Button>
      ) : (
        <Button asChild>
          <Link replace href={base + (keySource === 'none' ? '?tab=configure' : '?tab=playground')}>
            {keySource === 'none' ? 'Open workspace' : 'Open Playground'}{' '}
            <ArrowRight size={15} aria-hidden="true" />
          </Link>
        </Button>
      )}
    </footer>
  );
}
