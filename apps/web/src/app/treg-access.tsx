'use client';

import Link from 'next/link';

import { Building2, Globe, MailCheck, Network, Search, Users } from 'lucide-react';

import { saveTregAccess, saveTregCredential } from '@/actions/research';
import { saveTregCaps } from '@/actions/treg-catalog';
import { AccessCredentialForms } from '@/app/access-credential-forms';
import { TregCatalog } from '@/app/treg-catalog';
import { WorkspaceForm } from '@/app/workspace-form';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { assignedCatalog, recentTregActivity } from '@/lib/server/treg-catalog';
import { isTregOperation, type TregKeySource, tregOperations } from '@/lib/treg';

const keyLabels = {
  agent: 'Agent key',
  environment: 'Environment default',
  missing: 'Treg API key required',
};

export function TregAccess({
  activity,
  caps,
  grants: catalogGrants,
  revision,
  agentId,
  enabledTools,
  keySource,
}: {
  activity: Awaited<ReturnType<typeof recentTregActivity>>;
  caps: { day: number | null; month: number | null };
  grants: Awaited<ReturnType<typeof assignedCatalog>>;
  revision: number;
  agentId: string;
  enabledTools: string[];
  keySource: TregKeySource;
}) {
  const icons: Record<string, typeof Search> = {
    'treg.web.search': Globe,
    'treg.google.serp.organic': Search,
    'treg.people.search': Users,
    'treg.companies.enrich': Building2,
    'treg.people.email.verify': MailCheck,
  };
  const grants = new Set(enabledTools.filter(isTregOperation));
  return (
    <div className="research-access">
      <section aria-labelledby="treg-tools">
        <div className="editor-section-heading">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="treg-tools">
              <Network className="mr-2 inline size-5 text-primary" />
              Treg tools
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <a className="text-sm underline" href="#treg-key">
                {keyLabels[keySource]}
              </a>
              <span className="state-label">{grants.size + catalogGrants.length} granted</span>
            </div>
          </div>
          <p className="muted">
            Suggested lookups use your Treg balance. Each grant applies across all flows unless you
            add a tool exception.
          </p>
        </div>
        <WorkspaceForm
          key={JSON.stringify([agentId, [...grants]])}
          action={saveTregAccess}
          label="Save Treg access"
          saveState
        >
          <input type="hidden" name="revision" value={revision} />
          <input type="hidden" name="agentId" value={agentId} />
          <div className="research-tool-list">
            {Object.entries(tregOperations).map(([id, label]) => (
              <Field
                key={id}
                orientation="horizontal"
                className="research-tool-row items-center justify-between gap-4"
              >
                <FieldLabel htmlFor={id}>
                  {(() => {
                    const Icon = icons[id] ?? Search;
                    return <Icon className="size-4 text-muted-foreground" aria-hidden="true" />;
                  })()}
                  {label}
                </FieldLabel>
                <Switch
                  id={id}
                  name="tools"
                  value={id}
                  defaultChecked={grants.has(id as keyof typeof tregOperations)}
                />
              </Field>
            ))}
          </div>
        </WorkspaceForm>
      </section>
      <TregCatalog agentId={agentId} revision={revision} grants={catalogGrants} />
      <section aria-labelledby="treg-caps">
        <div className="editor-section-heading">
          <h2 id="treg-caps">Treg spending limits</h2>
          <p className="muted">
            Use whole US cents. An empty limit allows uncapped spending for that period.
          </p>
        </div>
        <WorkspaceForm action={saveTregCaps} label="Save spending limits" saveState>
          <input type="hidden" name="agentId" value={agentId} />
          <input type="hidden" name="revision" value={revision} />
          <div className="grid gap-3 sm:grid-cols-2">
            {(['day', 'month'] as const).map((period) => (
              <label key={period} className="grid gap-1 text-sm">
                {period === 'day' ? 'Daily cap' : 'Monthly cap'} (¢)
                <Input
                  type="number"
                  min={0}
                  step={1}
                  name={period}
                  defaultValue={caps[period] ?? ''}
                  placeholder="Unlimited"
                />
              </label>
            ))}
          </div>
        </WorkspaceForm>
      </section>
      {activity.length > 0 && (
        <section className="space-y-2">
          <h2>Recent Treg calls</h2>
          {activity.map((call) => (
            <details className="rounded-md border p-3 text-sm" key={call.id}>
              <summary className="flex flex-wrap justify-between gap-2">
                <strong>{call.operation}</strong>
                <span>
                  {call.status} ·{' '}
                  {call.charged === null
                    ? 'Pending charge'
                    : '$' + (call.charged / 1_000_000).toFixed(6)}
                </span>
              </summary>
              {call.excerpt && (
                <pre className="my-2 whitespace-pre-wrap break-all">{call.excerpt}</pre>
              )}
              {call.media && (
                <a href={'/agents/' + agentId + '/treg/' + call.id} download>
                  Download result
                </a>
              )}
            </details>
          ))}
        </section>
      )}
      <Link
        className="text-sm underline"
        href={'/agents/' + agentId + '?tab=access&access=availability'}
      >
        Configure flow exceptions
      </Link>
      <section aria-labelledby="treg-key">
        <div className="editor-section-heading">
          <h2 id="treg-key">Treg API key</h2>
          <p className="muted">{keyLabels[keySource]}</p>
        </div>
        <AccessCredentialForms
          agentId={agentId}
          hasAgentCredential={keySource === 'agent'}
          credentialAction={saveTregCredential}
          placeholder="Enter a Treg team key for this agent"
          credentialLabel="Treg agent API key"
        />
      </section>
    </div>
  );
}
