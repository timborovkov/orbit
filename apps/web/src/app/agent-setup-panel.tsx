'use client';

import type { ReactNode } from 'react';

import Link from 'next/link';

import { Check } from 'lucide-react';

import { updateEmailMailbox } from '@/actions/email';
import { setAgentLifecycle } from '@/actions/lifecycle';
import { saveConfiguration, saveCredential } from '@/actions/workspace';
import { useAction } from '@/app/use-action';
import { useHydrated } from '@/app/use-hydrated';
import { EditPanel } from '@/components/edit-panel';
import { Group } from '@/components/group';
import { SettingRow } from '@/components/setting-row';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { agentLinks } from '@/lib/agent-links';
import { type AgentSetup, type SetupStepId, setupStepTitles } from '@/lib/agent-setup';
import type { FormValues } from '@/lib/form-values';

interface Agent {
  agentId: string;
  agentName: string;
}

function ModelStep({ agentId, agentName }: Agent) {
  const hydrated = useHydrated();
  return (
    <>
      <p>{agentName} thinks with an AI model from OpenRouter. It needs a key from your account.</p>
      <EditPanel
        title="Connect an AI model"
        description="Stored encrypted, for this agent only. You will not see it again after saving."
        action={saveCredential}
        saveLabel="Save key"
        trigger={
          <Button type="button" disabled={!hydrated}>
            Add the key
          </Button>
        }
      >
        <input type="hidden" name="agentId" value={agentId} />
        <Field>
          <FieldLabel htmlFor="setup-key">OpenRouter API key</FieldLabel>
          <Input
            id="setup-key"
            type="password"
            name="credential"
            autoComplete="new-password"
            required
            maxLength={512}
          />
          <FieldDescription>
            Create one at openrouter.ai under Keys. Each agent keeps to its own spending limits.
          </FieldDescription>
        </Field>
      </EditPanel>
    </>
  );
}

function BriefStep({ agentName, brief }: Agent & { brief: FormValues }) {
  const hydrated = useHydrated();
  const saved = (name: string) => brief.find(([key]) => key === name)?.[1] ?? '';
  return (
    <>
      <p>It knows its job. Tell it how to go about it, as you would tell a new colleague.</p>
      <EditPanel
        title={`How ${agentName} should work`}
        size="wide"
        action={saveConfiguration}
        values={brief}
        owns={['mission', 'instructions']}
        trigger={
          <Button type="button" disabled={!hydrated}>
            Write its instructions
          </Button>
        }
      >
        <Field>
          <FieldLabel htmlFor="setup-mission">Its job</FieldLabel>
          <Textarea
            id="setup-mission"
            name="mission"
            rows={3}
            maxLength={2000}
            required
            defaultValue={saved('mission')}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="setup-instructions">Instructions</FieldLabel>
          <Textarea
            id="setup-instructions"
            name="instructions"
            rows={10}
            maxLength={12_000}
            required
            defaultValue={saved('instructions')}
            placeholder={
              'Answer questions about our product.\nKeep replies short and friendly.\nAsk a person when somebody wants a refund.'
            }
          />
        </Field>
      </EditPanel>
    </>
  );
}

function ChannelStep({
  agentId,
  agentName,
  emailConfigured,
}: Agent & { emailConfigured: boolean }) {
  const hydrated = useHydrated();
  const [pending, run] = useAction();
  return (
    <>
      <p>Pick one place to begin. {agentName} only drafts there until you go live.</p>
      <div className="group-surface setup-channels">
        <SettingRow
          label="Email"
          value={
            emailConfigured
              ? 'Gets its own address and answers what arrives'
              : 'Not available. Whoever runs the server has to connect Resend first'
          }
          control={
            emailConfigured && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!hydrated || pending}
                onClick={() => {
                  run(updateEmailMailbox, { agentId, enabled: 'true' });
                }}
              >
                {pending ? 'Creating…' : 'Create an address'}
              </Button>
            )
          }
        />
        <SettingRow
          label="X"
          value="Posts, replies and finds conversations"
          href={agentLinks.abilities(agentId, 'x')}
        />
        <SettingRow
          label="Browser"
          value="Reads and uses the websites you choose"
          href={agentLinks.abilities(agentId, 'browser')}
        />
      </div>
    </>
  );
}

function LiveStep({ agentId }: Agent) {
  const [pending, run] = useAction();
  return (
    <>
      <p>It starts sending where you allowed it, and still asks first where you said so.</p>
      <Button
        type="button"
        disabled={pending}
        onClick={() => {
          run(setAgentLifecycle, { agentId, lifecycle: 'live' });
        }}
      >
        {pending ? 'Going live…' : 'Go live'}
      </Button>
    </>
  );
}

/** The way from a new agent to a working one, one step at a time. */
export function AgentSetupPanel({
  setup,
  brief,
  emailConfigured,
  emailAddress,
  liveBlocker,
  ...agent
}: Agent & {
  setup: AgentSetup;
  /** The saved brief as its form sends it. */
  brief: FormValues;
  emailConfigured: boolean;
  /** The address people can write to, once it has one. */
  emailAddress?: string;
  liveBlocker: string | null;
}) {
  const { agentId, agentName } = agent;
  const step = (id: SetupStepId): ReactNode => {
    if (id === 'model') return <ModelStep {...agent} />;
    if (id === 'brief') return <BriefStep {...agent} brief={brief} />;
    if (id === 'channel') return <ChannelStep {...agent} emailConfigured={emailConfigured} />;
    if (id === 'live') return <LiveStep {...agent} />;
    return (
      <>
        <p>
          {liveBlocker?.startsWith('The newest evaluation')
            ? liveBlocker
            : `Give ${agentName} a real example and read what it writes. It needs one finished try before it can go live.`}
        </p>
        <Button asChild>
          <Link href={agentLinks.tryOut(agentId)}>Try it out</Link>
        </Button>
      </>
    );
  };
  return (
    <Group
      title={`Get ${agentName} working`}
      status={`${setup.done} of ${setup.steps.length} done`}
      description="Nothing reaches anyone until you go live."
    >
      <ol className="setup-steps" role="list">
        {setup.steps.map(({ id, done }, index) => {
          const current = id === setup.next;
          return (
            <li key={id} data-done={done} aria-current={current ? 'step' : undefined}>
              <span className="setup-marker" aria-hidden="true">
                {done ? <Check size={14} /> : index + 1}
              </span>
              <div>
                <h3>
                  {setupStepTitles[id]}
                  {done && <span className="sr-only"> (done)</span>}
                  {id === 'channel' && done && emailAddress && <small>{emailAddress}</small>}
                </h3>
                {current && <div className="setup-body">{step(id)}</div>}
              </div>
            </li>
          );
        })}
      </ol>
    </Group>
  );
}
