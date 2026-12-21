'use client';

import { useRef, useState, useTransition } from 'react';

import { Search } from 'lucide-react';

import { grantCatalogTool, revokeCatalogTool, searchTreg } from '@/actions/treg-catalog';
import { useHydrated } from '@/app/use-hydrated';
import { WorkspaceForm } from '@/app/workspace-form';
import { Button } from '@/components/ui/button';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { Input } from '@/components/ui/input';
import type { assignedCatalog } from '@/lib/server/treg-catalog';
import { isTregOperation, type TregContract } from '@/lib/treg';

export function TregCatalog({
  agentId,
  revision,
  grants,
}: {
  agentId: string;
  revision: number;
  grants: Awaited<ReturnType<typeof assignedCatalog>>;
}) {
  const hydrated = useHydrated();
  const submittedQuery = useRef('');
  const [source, setSource] = useState<'catalog' | 'team'>('catalog');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [response, setResponse] = useState<Awaited<ReturnType<typeof searchTreg>>>();
  const [pending, start] = useTransition();
  const hidden = (
    <>
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="revision" value={revision} />
    </>
  );
  function search(next: number, term = submittedQuery.current) {
    start(async () => {
      const found = await searchTreg({ agentId, source, query: term, page: next });
      submittedQuery.current = term;
      setResponse(found);
      setPage(next);
    });
  }
  return (
    <section className="space-y-3" aria-label="Operation catalog">
      <div className="editor-section-heading">
        <h2>Operation catalog</h2>
        <p className="muted">
          Find a provider operation and choose what this agent can do with it.
        </p>
      </div>
      <form
        className="flex flex-wrap gap-2"
        action={() => {
          search(0, query);
        }}
      >
        <ChoiceSelect
          aria-label="Catalog source"
          className="w-auto"
          disabled={!hydrated || pending}
          value={source}
          onValueChange={(value) => {
            setSource(value as typeof source);
            setResponse(undefined);
          }}
          options={[
            { value: 'catalog', label: 'Public catalog' },
            { value: 'team', label: 'Private team tools' },
          ]}
        />
        <Input
          className="min-w-40 flex-1"
          aria-label="Catalog search"
          placeholder="Keyword, provider or exact ID"
          readOnly={!hydrated}
          name="query"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        <Button disabled={!hydrated || pending} type="submit">
          <Search />
          {pending ? 'Searching…' : 'Search'}
        </Button>
      </form>
      {response && (
        <div aria-live="polite" className="space-y-2">
          <p className="muted">
            {response.error ??
              (response.items.length
                ? `Showing ${page * 10 + 1}–${page * 10 + response.items.length} of ${response.total}`
                : 'No matching operations.')}
          </p>
          {response.items.map((c) => (
            <OperationRow key={c.endpoint} contract={c} source={source} hidden={hidden} />
          ))}
          <div className="flex gap-2">
            {page > 0 && (
              <Button
                variant="outline"
                disabled={!hydrated || pending}
                onClick={() => search(page - 1)}
              >
                Previous
              </Button>
            )}
            {response.items.length === 10 && (page + 1) * 10 < response.total && (
              <Button
                variant="outline"
                disabled={!hydrated || pending}
                onClick={() => search(page + 1)}
              >
                Next
              </Button>
            )}
          </div>
        </div>
      )}
      {grants.length > 0 && (
        <>
          <h3>Granted operations</h3>
          {grants.map((g) => (
            <details key={g.id} className="rounded-md border p-3">
              <summary>
                {g.title} · {g.effect}
              </summary>
              <p className="my-2 break-all text-sm">
                {g.method} {g.path}
              </p>
              <WorkspaceForm variant="destructive" label="Remove grant" action={revokeCatalogTool}>
                {hidden}
                <input type="hidden" name="id" value={g.id} />
              </WorkspaceForm>
            </details>
          ))}
        </>
      )}
    </section>
  );
}
function OperationRow({
  contract: c,
  source,
  hidden,
}: {
  contract: TregContract;
  source: string;
  hidden: React.ReactNode;
}) {
  const suggested = source === 'catalog' && isTregOperation(c.endpoint);
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer">
        <strong>{c.title}</strong>
        <span className="ml-2 text-sm text-muted-foreground">
          {c.provider} · {c.kind}
        </span>
      </summary>
      <div className="mt-3 space-y-3 text-sm">
        <code className="break-all">{c.endpoint}</code>
        {source === 'catalog' && (
          <div className="break-all text-muted-foreground">
            {c.method} {c.path}
          </div>
        )}
        <p>{c.price}</p>
        <details>
          <summary>Input contract</summary>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all">
            {JSON.stringify(c.parameters, null, 2)}
          </pre>
        </details>
        <WorkspaceForm action={grantCatalogTool} label="Grant operation">
          {hidden}
          <input name="source" type="hidden" value={source} />
          <input name="endpoint" type="hidden" value={c.endpoint} />
          {source === 'team' ? (
            <div className="flex gap-2">
              <ChoiceSelect
                name="method"
                aria-label="HTTP method"
                className="w-auto"
                options={['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].map((m) => ({
                  value: m,
                  label: m,
                }))}
              />
              <Input name="path" aria-label="Fixed endpoint path" defaultValue="/" />
            </div>
          ) : (
            <>
              <input type="hidden" name="method" value={c.method} />
              <input type="hidden" name="path" value={c.path} />
            </>
          )}
          {suggested ? (
            <>
              <input name="effect" type="hidden" value="lookup" />
              <p>Suggested read-only lookup</p>
            </>
          ) : (
            <label className="grid gap-1">
              Operation effect
              <ChoiceSelect
                name="effect"
                defaultValue="write"
                options={[
                  { value: 'write', label: 'External action · apply outbound policy' },
                  { value: 'lookup', label: 'Read-only lookup' },
                ]}
              />
            </label>
          )}
        </WorkspaceForm>
      </div>
    </details>
  );
}
