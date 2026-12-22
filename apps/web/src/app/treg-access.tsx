'use client';

import { saveTregAccess, saveTregCredential } from '@/actions/research';
import { saveTregCaps } from '@/actions/treg-catalog';
import { AccessCredentialForms } from '@/app/access-credential-forms';
import { PriceBadge } from '@/app/price-badge';
import { TregCatalog } from '@/app/treg-catalog';
import { WorkspaceForm } from '@/app/workspace-form';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import type { assignedCatalog, recentTregActivity } from '@/lib/server/treg-catalog';
import { sharedPrice } from '@/lib/tool-prices';
import { isTregOperation, type TregKeySource, tregOperations } from '@/lib/treg';

const keyLabels = {
  agent: 'Connected with its own key.',
  environment: 'Connected with the shared key. Add one here to bill this agent separately.',
  missing: 'Not connected. These lookups need a key from your Treg account.',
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
  const grants = new Set(enabledTools.filter(isTregOperation));
  return (
    <div className="research-access">
      <section aria-labelledby="treg-tools">
        <div className="editor-section-heading">
          <div className="badged-title">
            <h2 id="treg-tools">Company and people data</h2>
            <PriceBadge price={sharedPrice(Object.keys(tregOperations))} />
          </div>
          <p className="muted">
            Paid lookups from Treg. Each one the agent uses is charged to your Treg balance.
          </p>
        </div>
        <WorkspaceForm
          key={JSON.stringify([agentId, [...grants]])}
          action={saveTregAccess}
          label="Save lookups"
          saveState
        >
          <input type="hidden" name="revision" value={revision} />
          <input type="hidden" name="agentId" value={agentId} />
          <div className="setting-list">
            {Object.entries(tregOperations).map(([id, label]) => (
              <div className="setting-switch" key={id}>
                <label htmlFor={id}>{label}</label>
                <Switch
                  id={id}
                  name="tools"
                  value={id}
                  defaultChecked={grants.has(id as keyof typeof tregOperations)}
                />
              </div>
            ))}
          </div>
        </WorkspaceForm>
      </section>
      <details className="form-disclosure" open={catalogGrants.length > 0}>
        <summary>
          More lookups from Treg
          {catalogGrants.length > 0 && (
            <span className="muted"> · {catalogGrants.length} added</span>
          )}
        </summary>
        <div className="form-disclosure-body">
          <TregCatalog agentId={agentId} revision={revision} grants={catalogGrants} />
        </div>
      </details>
      <section aria-labelledby="treg-caps">
        <div className="editor-section-heading">
          <h2 id="treg-caps">Limit for these lookups</h2>
          <p className="muted">In US cents. Leave it empty for no limit.</p>
        </div>
        <WorkspaceForm action={saveTregCaps} label="Save spending limits" saveState>
          <input type="hidden" name="agentId" value={agentId} />
          <input type="hidden" name="revision" value={revision} />
          <div className="grid gap-3 sm:grid-cols-2">
            {(['day', 'month'] as const).map((period) => (
              <label key={period} className="grid gap-1 text-sm">
                {period === 'day' ? 'Per day' : 'Per month'} (¢)
                <Input
                  type="number"
                  min={0}
                  step={1}
                  name={period}
                  defaultValue={caps[period] ?? ''}
                  placeholder="No limit"
                />
              </label>
            ))}
          </div>
        </WorkspaceForm>
      </section>
      {activity.length > 0 && (
        <section className="space-y-2">
          <h2>Recent lookups</h2>
          {activity.map((call) => (
            <details className="rounded-md border p-3 text-sm" key={call.id}>
              <summary className="flex flex-wrap justify-between gap-2">
                <strong>{call.operation}</strong>
                <span>
                  {call.status} ·{' '}
                  {call.charged === null
                    ? 'Cost not confirmed yet'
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
      <section aria-labelledby="treg-key">
        <div className="editor-section-heading">
          <h2 id="treg-key">Treg account</h2>
          <p className="muted">{keyLabels[keySource]}</p>
        </div>
        <AccessCredentialForms
          agentId={agentId}
          hasAgentCredential={keySource === 'agent'}
          credentialAction={saveTregCredential}
          placeholder="Enter a Treg team key for this agent"
          credentialLabel="Treg API key"
        />
      </section>
    </div>
  );
}
