import type { ReactNode } from 'react';

import { KeyRound } from 'lucide-react';

import { AccessCredentialForms } from '@/app/access-credential-forms';
import { TermHint } from '@/components/term-hint';
import { FieldDescription } from '@/components/ui/field';
import type { OpenRouterKeySource } from '@/lib/runtime/openrouter-key';

const serverKeyHint = (
  <TermHint hint="Set as OPENROUTER_API_KEY on the server">shared key</TermHint>
);

const copy: Record<OpenRouterKeySource, { status: string; detail: ReactNode }> = {
  agent: {
    status: 'Connected with its own key',
    detail: 'Enter a new key to replace it, or remove it to use the shared key if there is one.',
  },
  environment: {
    status: 'Connected with the shared key',
    detail: (
      <>
        Every agent without its own key uses the {serverKeyHint}. Add one here to bill this agent
        separately.
      </>
    ),
  },
  none: {
    status: 'Not connected',
    detail: 'Nothing can run until you add a key from your OpenRouter account.',
  },
};

export function AccessPanel({
  agentId,
  agentName,
  hasAgentCredential,
  keySource,
}: {
  agentId: string;
  agentName: string;
  hasAgentCredential: boolean;
  keySource: OpenRouterKeySource;
}) {
  const state = copy[keySource];
  return (
    <section id="credential" className="access-workbench">
      <div className="editor-section-heading">
        <h2>AI model</h2>
        <p className="muted">
          {agentName} thinks with models from OpenRouter, paid for with a key. Keys are stored
          encrypted and never shown again.
        </p>
      </div>
      <div className="connection-status">
        <KeyRound size={20} aria-hidden="true" />
        <div>
          <h3>{state.status}</h3>
          <FieldDescription className="mt-1" role="status">
            {state.detail}
          </FieldDescription>
        </div>
      </div>
      <AccessCredentialForms
        agentId={agentId}
        hasAgentCredential={hasAgentCredential}
        credentialLabel="OpenRouter API key"
      />
    </section>
  );
}
