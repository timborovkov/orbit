'use client';

import { useState } from 'react';

import { Plus, Search } from 'lucide-react';

import { DiscoveryQueryEditor } from '@/app/discovery-query-editor';
import { SerializedConfigField } from '@/app/serialized-config-field';
import { ExternalLink } from '@/components/external-link';
import { Button } from '@/components/ui/button';
import { FieldLabel } from '@/components/ui/field';
import { Switch } from '@/components/ui/switch';
import type { XSearchQuery } from '@/lib/runtime/x/search-query';

type QueryRow = XSearchQuery & { id: string };

function newRow(query?: XSearchQuery, id: string = crypto.randomUUID()): QueryRow {
  return { id, query: '', postType: 'both', ...query };
}

/** The searches an administrator suggests to the agent, which searches X by itself. */
export function XSearchFields({
  initialQueries,
  initialPaused,
  prefix,
}: {
  initialQueries: XSearchQuery[];
  /** Templates hold the switch here. An agent has it on its Abilities page. */
  initialPaused?: boolean;
  prefix: string;
}) {
  const [queries, setQueries] = useState<QueryRow[]>(() =>
    initialQueries.length
      ? initialQueries.map((q, i) => newRow(q, String(i)))
      : [newRow(undefined, '0')],
  );
  const [paused, setPaused] = useState(initialPaused ?? false);

  const filledQueries = queries
    .filter((row) => row.query.trim())
    .map(({ query, postType, maxAgeHours }) => ({ query: query.trim(), postType, maxAgeHours }));
  function updateRow(id: string, changes: Partial<XSearchQuery>) {
    setQueries((current) => current.map((row) => (row.id === id ? { ...row, ...changes } : row)));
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
                {paused ? 'Suggestions are off' : 'Suggestions are on'}
              </FieldLabel>
              <Switch
                id={`${prefix}-x-discovery-paused`}
                checked={!paused}
                onCheckedChange={(enabled) => setPaused(!enabled)}
                aria-label="Suggest X searches"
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
            update={(changes) => updateRow(row.id, changes)}
            remove={
              queries.length > 1
                ? () => setQueries((current) => current.filter((entry) => entry.id !== row.id))
                : undefined
            }
          />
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
                  X cannot search it. Tell the agent in its instructions which places matter; it
                  sees the location on a profile it reads.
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
    </section>
  );
}
