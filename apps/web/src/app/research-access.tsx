'use client';

import { useState } from 'react';

import { saveFirecrawlCredential, saveWebResearchAccess } from '@/actions/research';
import { AccessCredentialForms } from '@/app/access-credential-forms';
import { PriceBadge } from '@/app/price-badge';
import { SeedListEditor } from '@/app/seed-list-editor';
import { WorkspaceForm } from '@/app/workspace-form';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  type ResearchKeySource,
  WEB_CRAWL,
  WEB_READ,
  WEB_SEARCH,
  type WebTool,
} from '@/lib/research';
import type { WebResearchSeeds } from '@/lib/runtime/research/seeds';
import { toolPrice } from '@/lib/tool-prices';

const researchTools = [
  {
    id: WEB_SEARCH,
    label: 'Search the web',
    description: 'Finds pages about a topic.',
  },
  {
    id: WEB_READ,
    label: 'Read a web page',
    description: 'Opens a public page and keeps the link as its source.',
  },
  {
    id: WEB_CRAWL,
    label: 'Read a whole site',
    description: 'Follows links and reads many pages, only on the sites you list.',
  },
] as const;

const connectionLabels: Record<ResearchKeySource, string> = {
  agent: 'Connected with its own key.',
  environment: 'Connected with the shared key. Add one here to bill this agent separately.',
  keyless: 'Connected to your own Firecrawl server without a key.',
  missing: 'Not connected. Web research needs a key from your Firecrawl account.',
};

type ResearchGrants = {
  agentId: string;
  tools: WebTool[];
  scopes: string[];
  seeds: WebResearchSeeds;
};

function ResearchGrantSettings({
  agentId,
  tools,
  scopes,
  seeds,
  keySource,
}: ResearchGrants & { keySource: ResearchKeySource }) {
  const [enabled, setEnabled] = useState<Record<WebTool, boolean>>(() => ({
    [WEB_SEARCH]: tools.includes(WEB_SEARCH),
    [WEB_READ]: tools.includes(WEB_READ),
    [WEB_CRAWL]: tools.includes(WEB_CRAWL),
  }));

  return (
    <section aria-labelledby="research-access-heading">
      <div className="editor-section-heading">
        <h2 id="research-access-heading">Web research</h2>
        <p className="muted">Lets the agent look things up on the public web while it works.</p>
      </div>
      <WorkspaceForm action={saveWebResearchAccess} label="Save web research" saveState>
        <input type="hidden" name="agentId" value={agentId} />
        {(Object.keys(enabled) as WebTool[]).map((id) =>
          enabled[id] ? <input key={`tool-${id}`} type="hidden" name="tools" value={id} /> : null,
        )}
        <div className="setting-list">
          {researchTools.map(({ id, label, description }) => (
            <div className="setting-switch" key={id}>
              <div>
                <div className="badged-title">
                  <label htmlFor={id}>{label}</label>
                  <PriceBadge price={toolPrice(id, keySource)} />
                </div>
                <p id={id + '-description'} className="muted">
                  {description}
                </p>
              </div>
              <Switch
                id={id}
                checked={enabled[id]}
                aria-describedby={id + '-description'}
                aria-label={label}
                onCheckedChange={(value) => {
                  setEnabled((previous) => ({ ...previous, [id]: value }));
                }}
              />
            </div>
          ))}
        </div>

        <Field hidden={!enabled[WEB_CRAWL]}>
          <FieldLabel htmlFor="web-crawl-scopes">Sites it may read in full</FieldLabel>
          <Textarea
            id="web-crawl-scopes"
            name="scopes"
            rows={4}
            maxLength={10_000}
            defaultValue={scopes.join('\n')}
            placeholder="https://example.com/docs"
            aria-describedby="web-crawl-help"
          />
          <FieldDescription id="web-crawl-help">
            One address per line. A single * allows any public site.
          </FieldDescription>
        </Field>

        <details className="form-disclosure" open={seeds.queries.length + seeds.sources.length > 0}>
          <summary>Where to look first</summary>
          <div className="form-disclosure-body">
            <div className="research-seeds">
              <div className="editor-section-heading">
                <h3>Searches to start from</h3>
                <p className="muted">
                  Suggestions for the agent. It still decides what to search for.
                </p>
              </div>
              <SeedListEditor
                key={`queries-${seeds.queries.join('\u0001')}`}
                name="seedQuery"
                label="Search phrase"
                initialValues={seeds.queries}
                placeholder="e.g. AI agent observability best practices"
                maxLength={500}
              />
            </div>

            <div className="research-seeds">
              <div className="editor-section-heading">
                <h3>Sites to prefer</h3>
                <p className="muted">Pages it should try before the rest of the web.</p>
              </div>
              <SeedListEditor
                key={`sources-${seeds.sources.join('\u0001')}`}
                name="seedSource"
                label="Site or page"
                initialValues={seeds.sources}
                placeholder="https://example.com/docs"
                maxLength={2048}
              />
            </div>
          </div>
        </details>
      </WorkspaceForm>
    </section>
  );
}

export function ResearchAccess({
  keySource,
  ...grants
}: ResearchGrants & { keySource: ResearchKeySource }) {
  return (
    <div className="research-access">
      <ResearchGrantSettings
        key={JSON.stringify([grants.tools, grants.scopes, grants.seeds])}
        {...grants}
        keySource={keySource}
      />
      <section aria-labelledby="research-credential-heading">
        <div className="editor-section-heading">
          <h2 id="research-credential-heading">Firecrawl</h2>
          <p className="muted">{connectionLabels[keySource]}</p>
        </div>
        <AccessCredentialForms
          agentId={grants.agentId}
          hasAgentCredential={keySource === 'agent'}
          credentialAction={saveFirecrawlCredential}
          placeholder="Enter a Firecrawl key for this agent"
          credentialLabel="Firecrawl API key"
        />
      </section>
    </div>
  );
}
