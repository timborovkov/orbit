'use client';

import { useState, useTransition } from 'react';

import { ChevronDown, Plus, Search, SlidersHorizontal } from 'lucide-react';

import { previewXDiscoveryQuery } from '@/actions/discovery';
import { DiscoveryFilterFields } from '@/app/discovery-filter-fields';
import { DiscoveryPreviewList } from '@/app/discovery-preview-list';
import { DiscoveryQueryEditor } from '@/app/discovery-query-editor';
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
}: {
  agentId?: string;
  initialQueries: XSearchQuery[];
  initialPaused: boolean;
  initialMaxPosts: number;
  initialFilters: DiscoveryFilters;
  prefix: string;
}) {
  const [queries, setQueries] = useState<QueryRow[]>(() =>
    initialQueries.length
      ? initialQueries.map((q, i) => newRow(q, String(i)))
      : [newRow(undefined, '0')],
  );
  const [paused, setPaused] = useState(initialPaused);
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
    <section className="discovery-fields" aria-labelledby={`${prefix}-x-search-title`}>
      <div className="discovery-source-heading">
        <div className="discovery-source-name">
          <Search size={20} aria-hidden="true" />
          <h3 id={`${prefix}-x-search-title`}>X search</h3>
        </div>
        <div className="discovery-poll-switch">
          <FieldLabel htmlFor={`${prefix}-x-discovery-paused`}>
            {paused ? 'Polling paused' : 'Polling on'}
          </FieldLabel>
          <Switch
            id={`${prefix}-x-discovery-paused`}
            checked={!paused}
            onCheckedChange={(enabled) => setPaused(!enabled)}
            aria-label="X discovery polling"
          />
        </div>
      </div>
      <input type="hidden" name="xDiscoveryPaused" value={paused ? 'true' : 'false'} />
      <input type="hidden" name="xSearchQuerySettings" value={JSON.stringify(filledQueries)} />

      <section className="discovery-queries" aria-label="Search queries">
        <div className="discovery-section-heading">
          <h4>Queries</h4>
          {queries.length < 10 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setQueries((current) => [...current, newRow()])}
            >
              <Plus size={15} aria-hidden="true" /> Add query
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
      </section>

      <div className="discovery-settings-list">
        <DiscoveryFilterFields prefix={prefix} initial={initialFilters} />
        <details className="discovery-setting">
          <summary>
            <SlidersHorizontal size={16} aria-hidden="true" />
            <span>
              <strong>Polling limits</strong>
              <small>Up to {maxPosts} posts per poll across all queries</small>
            </span>
            <ChevronDown size={16} className="disclosure-chevron" aria-hidden="true" />
          </summary>
          <div className="discovery-setting-body">
            <Field>
              <FieldLabel htmlFor={`${prefix}-x-discovery-max-posts`}>Posts per poll</FieldLabel>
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
    </section>
  );
}
