'use client';

import { useState, useTransition } from 'react';

import { ChevronDown, Plus, Search, SlidersHorizontal } from 'lucide-react';

import { previewXDiscoveryQuery } from '@/actions/discovery';
import { DiscoveryFilterFields } from '@/app/discovery-filter-fields';
import { DiscoveryPreviewList } from '@/app/discovery-preview-list';
import { DiscoveryQueryEditor } from '@/app/discovery-query-editor';
import { SerializedConfigField } from '@/app/serialized-config-field';
import { ExternalLink } from '@/components/external-link';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { discoveryCostHint } from '@/lib/runtime/x/discovery-cost';
import type { DiscoveryFilters } from '@/lib/runtime/x/discovery-filters';
import type { XSearchQuery } from '@/lib/runtime/x/search-query';
import type { DiscoveryPreviewResult } from '@/lib/server/discovery-preview';

type QueryRow = XSearchQuery & { id: string };

function newRow(query?: XSearchQuery, id: string = crypto.randomUUID()): QueryRow {
  return { id, query: '', postType: 'both', ...query };
}

export function XSearchFields({
  agentId,
  initialQueries,
  initialPaused,
  initialMaxPosts,
  initialFilters,
  prefix,
  searchesOnly = false,
}: {
  agentId?: string;
  initialQueries: XSearchQuery[];
  /** Templates hold the switch here. An agent has it on the search activity. */
  initialPaused?: boolean;
  initialMaxPosts: number;
  initialFilters: DiscoveryFilters;
  prefix: string;
  /** An agent keeps its filters and pace as settings of their own. */
  searchesOnly?: boolean;
}) {
  const [queries, setQueries] = useState<QueryRow[]>(() =>
    initialQueries.length
      ? initialQueries.map((q, i) => newRow(q, String(i)))
      : [newRow(undefined, '0')],
  );
  const [paused, setPaused] = useState(initialPaused ?? false);
  const [maxPosts, setMaxPosts] = useState(initialMaxPosts);
  const [testedRow, setTestedRow] = useState('');
  const [preview, setPreview] = useState<DiscoveryPreviewResult | null>(null);
  const [pending, startTransition] = useTransition();

  const filledQueries = queries
    .filter((row) => row.query.trim())
    .map(({ query, postType, maxAgeHours }) => ({ query: query.trim(), postType, maxAgeHours }));
  function updateRow(id: string, changes: Partial<XSearchQuery>) {
    setQueries((current) => current.map((row) => (row.id === id ? { ...row, ...changes } : row)));
  }
  const costHint = discoveryCostHint({
    queryCount: filledQueries.length,
    maxPostsPerPoll: maxPosts,
    paused,
  });

  function runPreview(row: QueryRow, editor: HTMLFormElement | null) {
    const trimmed = row.query.trim();
    if (!agentId || !trimmed) return;
    setTestedRow(row.id);
    setPreview(null);
    startTransition(async () => {
      const form = new FormData();
      const editorData = editor && new FormData(editor);
      for (const name of ['xDiscoveryFilters', 'mission', 'engagementCriteria']) {
        const value = editorData?.get(name);
        if (typeof value === 'string') form.set(name, value);
      }
      form.set('postType', row.postType);
      if (row.maxAgeHours !== undefined) form.set('maxAgeHours', String(row.maxAgeHours));
      form.set('agentId', agentId);
      form.set('query', trimmed);
      form.set('maxPosts', String(maxPosts));
      setPreview(await previewXDiscoveryQuery(form));
    });
  }

  return (
    <section className="discovery-fields" aria-label="X search">
      {initialPaused !== undefined && (
        <>
          <div className="discovery-source-heading">
            <div className="discovery-source-name">
              <Search size={20} aria-hidden="true" />
              <h3>X search</h3>
            </div>
            <div className="discovery-poll-switch">
              <FieldLabel htmlFor={`${prefix}-x-discovery-paused`}>
                {paused ? 'Searching is off' : 'Searching is on'}
              </FieldLabel>
              <Switch
                id={`${prefix}-x-discovery-paused`}
                checked={!paused}
                onCheckedChange={(enabled) => setPaused(!enabled)}
                aria-label="Search X automatically"
              />
            </div>
          </div>
          <SerializedConfigField name="xDiscoveryPaused" value={paused ? 'true' : 'false'} />
        </>
      )}
      <SerializedConfigField name="xSearchQuerySettings" value={JSON.stringify(filledQueries)} />

      <section className="discovery-queries" aria-label="Search queries">
        <div className="discovery-section-heading">
          <h4>What to search X for</h4>
          {queries.length < 10 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setQueries((current) => [...current, newRow()])}
            >
              <Plus size={15} aria-hidden="true" /> Add search
            </Button>
          )}
        </div>
        {queries.map((row, index) => (
          <DiscoveryQueryEditor
            key={row.id}
            id={`${prefix}-x-query-${row.id}`}
            index={index}
            row={row}
            update={(changes) => {
              updateRow(row.id, changes);
              if (testedRow === row.id) setTestedRow('');
            }}
            remove={
              queries.length > 1
                ? () => setQueries((current) => current.filter((entry) => entry.id !== row.id))
                : undefined
            }
            test={agentId ? (form) => runPreview(row, form) : undefined}
            pending={pending}
            testing={pending && testedRow === row.id}
          >
            {testedRow === row.id && preview?.error && (
              <p className="discovery-test-error form-error" role="alert">
                {preview.error}
              </p>
            )}
            {testedRow === row.id && preview?.posts && (
              <DiscoveryPreviewList preview={preview.posts} message={preview.message} />
            )}
          </DiscoveryQueryEditor>
        ))}
        <details className="min-w-0 text-sm">
          <summary className="cursor-pointer font-medium">Search tips</summary>
          <div className="mt-3 space-y-3 text-pretty [overflow-wrap:anywhere]">
            <ol className="list-decimal space-y-2 ps-5">
              <li>
                Start with a keyword like <code>coffee</code>. A space requires both terms, as in{' '}
                <code>coffee beans</code>. Use straight quotes for an exact phrase like{' '}
                <code>&quot;cold brew&quot;</code>.
              </li>
              <li>
                Group alternatives with uppercase <code>OR</code>. For English posts about either
                drink, excluding reposts, use{' '}
                <code>(coffee OR &quot;cold brew&quot;) lang:en -is:retweet</code>.
              </li>
            </ol>
            <dl className="space-y-2">
              <div>
                <dt className="font-medium">Post geotag</dt>
                <dd>
                  <code>coffee place_country:FI</code> finds coffee posts tagged in Finland. Posts
                  without a geotag are excluded. For a radius around Helsinki, use{' '}
                  <code>coffee point_radius:[24.94 60.17 10km]</code> (longitude, latitude, radius).
                </dd>
              </div>
              <div>
                <dt className="font-medium">Place mentioned in the post</dt>
                <dd>
                  <code>coffee (Finland OR Suomi)</code> matches either name alongside coffee.
                  Authors can post from anywhere.
                </dd>
              </div>
              <div>
                <dt className="font-medium">Profile location text</dt>
                <dd>
                  Add this rule under “Skip some posts” to match a location the author typed into
                  their profile. Orbit checks it after fetching posts.
                </dd>
              </div>
              <div>
                <dt className="font-medium">Account based in</dt>
                <dd>
                  X displays an inferred country or region under “About this account”. This field is
                  unavailable in Orbit’s X API search. If you have checked an account’s country, use{' '}
                  <code>from:username</code> with its handle to search its posts.
                </dd>
              </div>
            </dl>
            <ExternalLink
              className="underline underline-offset-2"
              href="https://docs.x.com/x-api/posts/search/integrate/operators"
            >
              X search operator reference
            </ExternalLink>
          </div>
        </details>
      </section>

      {!searchesOnly && (
        <div className="discovery-settings-list">
          <DiscoveryFilterFields prefix={prefix} initial={initialFilters} />
          <details className="discovery-setting">
            <summary>
              <SlidersHorizontal size={16} aria-hidden="true" />
              <span>
                <strong>How many posts to read</strong>
                <small>Up to {maxPosts} posts each time, across all searches</small>
              </span>
              <ChevronDown size={16} className="disclosure-chevron" aria-hidden="true" />
            </summary>
            <div className="discovery-setting-body">
              <Field>
                <FieldLabel htmlFor={`${prefix}-x-discovery-max-posts`}>
                  Posts to read each time
                </FieldLabel>
                <Input
                  id={`${prefix}-x-discovery-max-posts`}
                  name="xDiscoveryMaxPostsPerPoll"
                  type="number"
                  min={1}
                  max={50}
                  value={maxPosts}
                  onChange={(event) => setMaxPosts(Number(event.target.value))}
                  className="max-w-[140px]"
                  aria-describedby={`${prefix}-cost`}
                />
                <FieldDescription id={`${prefix}-cost`}>{costHint}</FieldDescription>
              </Field>
            </div>
          </details>
        </div>
      )}
    </section>
  );
}
