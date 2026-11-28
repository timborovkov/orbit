'use client';

import { useState, useTransition } from 'react';

import { Loader, Plus, Radar, Trash2 } from 'lucide-react';

import { previewXDiscoveryQuery } from '@/actions/discovery';
import { DiscoveryFilterFields } from '@/app/discovery-filter-fields';
import { DiscoveryPreviewList } from '@/app/discovery-preview-list';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { discoveryCostHint } from '@/lib/runtime/x/discovery-cost';
import type { DiscoveryFilters } from '@/lib/runtime/x/discovery-filters';
import type { XSearchQuery } from '@/lib/runtime/x/search-query';
import type { DiscoveryPreviewPost } from '@/lib/server/discovery-preview';

type QueryRow = XSearchQuery & { id: string };

function newRow(query?: XSearchQuery): QueryRow {
  return { id: crypto.randomUUID(), query: '', postType: 'both', ...query };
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
    initialQueries.length ? initialQueries.map(newRow) : [newRow()],
  );
  const [paused, setPaused] = useState(initialPaused);
  const [maxPosts, setMaxPosts] = useState(initialMaxPosts);
  const [previewQuery, setPreviewQuery] = useState('');
  const [preview, setPreview] = useState<DiscoveryPreviewPost[] | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewMeta, setPreviewMeta] = useState<string | null>(null);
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
    if (!agentId) {
      setPreviewError('Save the agent first, then test a query.');
      return;
    }
    const trimmed = row.query.trim();
    if (!trimmed) {
      setPreviewError('Enter a query to preview.');
      return;
    }
    setPreviewQuery(trimmed);
    setPreviewError(null);
    setPreview(null);
    setPreviewMeta(null);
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
      const result = await previewXDiscoveryQuery(form);
      if (result.error) {
        setPreviewError(result.error);
        return;
      }
      setPreview(result.posts ?? []);
      setPreviewMeta(result.message ?? null);
    });
  }

  return (
    <section className="discovery-fields" aria-labelledby={`${prefix}-x-search-title`}>
      <h3 id={`${prefix}-x-search-title`}>X search</h3>
      <input type="hidden" name="xDiscoveryPaused" value={paused ? 'true' : 'false'} />
      <input type="hidden" name="xSearchQuerySettings" value={JSON.stringify(filledQueries)} />

      <Field
        orientation="horizontal"
        className="discovery-pause-row items-center justify-between gap-4"
      >
        <div className="space-y-1">
          <FieldLabel htmlFor={`${prefix}-x-discovery-paused`}>Polling</FieldLabel>
          <FieldDescription>
            When paused, queries stay saved but Orbit does not call X until you resume.
          </FieldDescription>
        </div>
        <Switch
          id={`${prefix}-x-discovery-paused`}
          checked={!paused}
          onCheckedChange={(enabled) => {
            setPaused(!enabled);
          }}
          aria-label="X discovery polling"
        />
      </Field>

      <Field>
        <FieldLabel htmlFor={`${prefix}-x-discovery-max-posts`}>Posts per poll</FieldLabel>
        <Input
          id={`${prefix}-x-discovery-max-posts`}
          name="xDiscoveryMaxPostsPerPoll"
          type="number"
          min={1}
          max={50}
          value={maxPosts}
          onChange={(event) => {
            const next = Number(event.target.value);
            setMaxPosts(Number.isFinite(next) ? next : 10);
          }}
          className="max-w-[140px]"
        />
        <FieldDescription>Hard cap across all queries for each poll cycle (1–50).</FieldDescription>
      </Field>

      <DiscoveryFilterFields prefix={prefix} initial={initialFilters} />

      <div className="discovery-query-list" role="group" aria-label="X search queries">
        {queries.map((row, index) => (
          <div key={row.id} className="discovery-query-row">
            <Field className="min-w-0 flex-1">
              <FieldLabel htmlFor={`${prefix}-x-query-${row.id}`}>
                Search query {queries.length > 1 ? index + 1 : ''}
              </FieldLabel>
              <Input
                id={`${prefix}-x-query-${row.id}`}
                value={row.query}
                maxLength={512}
                placeholder='e.g. "product launch" OR founder -is:retweet lang:en'
                onChange={(event) => {
                  updateRow(row.id, { query: event.target.value });
                }}
              />
            </Field>
            <Field className="discovery-query-age">
              <FieldLabel htmlFor={`${prefix}-age-${row.id}`}>Max age (hours)</FieldLabel>
              <Input
                id={`${prefix}-age-${row.id}`}
                type="number"
                min={0.25}
                max={168}
                step="any"
                placeholder="Agent default"
                value={row.maxAgeHours ?? ''}
                onChange={(event) =>
                  updateRow(row.id, {
                    maxAgeHours: event.target.value ? Number(event.target.value) : undefined,
                  })
                }
              />
            </Field>
            <Field className="discovery-filter-op">
              <FieldLabel htmlFor={`${prefix}-type-${row.id}`}>Post type</FieldLabel>
              <select
                aria-label={`Post type for query ${index + 1}`}
                id={`${prefix}-type-${row.id}`}
                value={row.postType}
                onChange={(event) =>
                  updateRow(row.id, { postType: event.target.value as XSearchQuery['postType'] })
                }
              >
                <option value="both">Both</option>
                <option value="original">Original posts</option>
                <option value="reply">Replies</option>
              </select>
            </Field>
            <div className="discovery-query-actions">
              {agentId && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending || !row.query.trim()}
                  onClick={(event) => {
                    runPreview(row, event.currentTarget.form);
                  }}
                >
                  {pending && previewQuery === row.query.trim() ? (
                    <Loader size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Radar size={14} aria-hidden="true" />
                  )}
                  Test query
                </Button>
              )}
              {queries.length > 1 && (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Remove query ${index + 1}`}
                  onClick={() => {
                    setQueries((current) => {
                      const next = current.filter((entry) => entry.id !== row.id);
                      return next.length ? next : [newRow()];
                    });
                  }}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>

      {queries.length < 10 && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            setQueries((current) => [...current, newRow()]);
          }}
        >
          <Plus size={14} aria-hidden="true" />
          Add query
        </Button>
      )}

      <p className="field-hint discovery-cost-hint">{costHint}</p>
      <p className="field-hint">
        Filters run before the relevance pre-filter and model evaluation. Test query shows which
        sample posts pass or fail and why.
      </p>

      {previewError && (
        <p className="form-error" role="alert">
          {previewError}
        </p>
      )}
      {previewMeta && (
        <p className="muted" role="status">
          {previewMeta}
        </p>
      )}
      {preview && <DiscoveryPreviewList preview={preview} />}
    </section>
  );
}
