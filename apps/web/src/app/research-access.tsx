import { saveFirecrawlCredential, saveWebResearchAccess } from '@/actions/research';
import { AccountPanel } from '@/app/ability-panel';
import { AbilityPlace } from '@/app/ability-place';
import { AbilityRow } from '@/app/ability-row';
import { AccessCredentialForms } from '@/app/access-credential-forms';
import { SeedListEditor } from '@/app/seed-list-editor';
import { EditRow } from '@/components/edit-row';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import type { FormValues } from '@/lib/form-values';
import {
  type ResearchKeySource,
  WEB_CRAWL,
  WEB_READ,
  WEB_SEARCH,
  type WebTool,
} from '@/lib/research';
import type { WebResearchSeeds } from '@/lib/runtime/research/seeds';
import { plainTextSnippet } from '@/lib/text/plain-snippet';
import { toolPrice } from '@/lib/tool-prices';

const connections: Record<ResearchKeySource, { status: string; detail: string }> = {
  agent: { status: 'Connected with its own key', detail: 'Its own Firecrawl key pays.' },
  environment: {
    status: 'Connected with the shared key',
    detail: 'Add a key here to bill this agent separately.',
  },
  keyless: { status: 'Connected', detail: 'Your own Firecrawl server needs no key.' },
  missing: {
    status: 'Not connected',
    detail: 'Web research needs a Firecrawl key here, or a Treg key under Lookups.',
  },
};

const summary = (items: string[], none: string) =>
  items.length
    ? `${plainTextSnippet(items[0], 60)}${items.length > 1 ? ` and ${items.length - 1} more` : ''}`
    : none;

/** Treg answers searches and page reads. Firecrawl backs it up and reads whole sites. */
function accountOf(keySource: ResearchKeySource, treg: boolean) {
  const missing = keySource === 'missing';
  if (!treg)
    return { ...connections[keySource], label: missing ? 'Connect' : 'Key', problem: missing };
  return {
    status: missing ? 'Connected through Treg' : 'Connected through Treg, then Firecrawl',
    detail: 'Reads whole sites, and is the backup when Treg cannot search or read a page.',
    label: missing ? 'Add Firecrawl' : 'Key',
    problem: false,
  };
}

/** What stops the agent from reading whole sites, if it may. */
function crawlObstacle({
  tools,
  scopes,
  keySource,
  treg,
}: Pick<Parameters<typeof ResearchPlace>[0], 'tools' | 'scopes' | 'keySource' | 'treg'>) {
  if (!tools.includes(WEB_CRAWL)) return undefined;
  if (treg && keySource === 'missing') return 'Needs a Firecrawl key';
  return scopes.length ? undefined : 'Needs the sites it may read';
}

/** What the agent may look up on the public web. */
export function ResearchPlace({
  agentId,
  tools,
  scopes,
  seeds,
  keySource,
  treg,
}: {
  agentId: string;
  tools: WebTool[];
  scopes: string[];
  seeds: WebResearchSeeds;
  keySource: ResearchKeySource;
  /** Treg answers searches and page reads first, and Firecrawl is the backup. */
  treg: boolean;
}) {
  const account = accountOf(keySource, treg);
  const crawlBlock = crawlObstacle({ tools, scopes, keySource, treg });
  const unused =
    !tools.length &&
    !scopes.length &&
    !seeds.queries.length &&
    !seeds.sources.length &&
    keySource !== 'agent';
  const part = (name: string): FormValues => [
    ['agentId', agentId],
    ['part', name],
  ];
  const row = (tool: WebTool) => ({
    id: tool,
    price: toolPrice(tool, { keySource, treg }),
    choice: {
      value: String(tools.includes(tool)),
      options: [
        { value: 'false', label: 'Off' },
        { value: 'true', label: 'On' },
      ],
      name: 'enabled',
      values: [...part('tool'), ['tool', tool]] satisfies FormValues,
      action: saveWebResearchAccess,
    },
  });
  const noSites = tools.includes(WEB_CRAWL) && !scopes.length;
  return (
    <AbilityPlace
      id="research"
      title="Web research"
      unused={unused ? 'Search the web and read pages while it works' : undefined}
      panels={[WEB_SEARCH, WEB_READ, WEB_CRAWL, 'research-key']}
      status={
        <span data-problem={(account.problem && tools.length > 0) || undefined}>
          {account.status}
        </span>
      }
      action={
        <AccountPanel
          id="research-key"
          label={account.label}
          title="Firecrawl key"
          description={account.detail}
        >
          <AccessCredentialForms
            agentId={agentId}
            hasAgentCredential={keySource === 'agent'}
            credentialAction={saveFirecrawlCredential}
            placeholder="Enter a Firecrawl key for this agent"
            credentialLabel="Firecrawl API key"
          />
        </AccountPanel>
      }
    >
      <AbilityRow
        {...row(WEB_SEARCH)}
        title="Search the web"
        description="Finds pages about a topic. It decides itself what to search for."
      >
        <div className="group-surface">
          <EditRow
            key={seeds.queries.join('\n')}
            label="Searches to start from"
            value={summary(seeds.queries, 'Its own choice')}
            unset={!seeds.queries.length}
            values={part('queries')}
            action={saveWebResearchAccess}
          >
            <SeedListEditor
              name="seedQuery"
              label="Search phrase"
              initialValues={seeds.queries}
              placeholder="e.g. AI agent observability best practices"
              maxLength={500}
            />
          </EditRow>
        </div>
      </AbilityRow>
      <AbilityRow
        {...row(WEB_READ)}
        title="Read a web page"
        description="Opens a public page and keeps the link as its source."
      >
        <div className="group-surface">
          <EditRow
            key={seeds.sources.join('\n')}
            label="Sites to prefer"
            value={summary(seeds.sources, 'None')}
            unset={!seeds.sources.length}
            description="Pages it tries before the rest of the web."
            values={part('sources')}
            action={saveWebResearchAccess}
          >
            <SeedListEditor
              name="seedSource"
              label="Site or page"
              initialValues={seeds.sources}
              placeholder="https://example.com/docs"
              maxLength={2048}
            />
          </EditRow>
        </div>
      </AbilityRow>
      <AbilityRow
        {...row(WEB_CRAWL)}
        title="Read a whole site"
        description="Follows links and reads many pages, only on the sites you list."
        line={crawlBlock}
        problem={Boolean(crawlBlock)}
      >
        <div className="group-surface">
          <EditRow
            label="Sites it may read in full"
            value={summary(scopes, 'None yet')}
            unset={!scopes.length}
            problem={noSites}
            values={part('scopes')}
            action={saveWebResearchAccess}
          >
            <Field>
              <FieldLabel htmlFor="web-crawl-scopes">Sites</FieldLabel>
              <Textarea
                id="web-crawl-scopes"
                name="scopes"
                rows={6}
                maxLength={10_000}
                defaultValue={scopes.join('\n')}
                placeholder="https://example.com/docs"
                aria-describedby="web-crawl-help"
              />
              <FieldDescription id="web-crawl-help">
                One address per line. A single * allows any public site.
              </FieldDescription>
            </Field>
          </EditRow>
        </div>
      </AbilityRow>
    </AbilityPlace>
  );
}
