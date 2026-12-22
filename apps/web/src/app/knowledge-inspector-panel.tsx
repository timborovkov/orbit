'use client';

import { CircleAlert, Search } from 'lucide-react';

import { type InspectionHit, knowledgeSourceHref } from '@/app/knowledge-shared';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group';

export function KnowledgeInspectorPanel({
  agentId,
  query,
  pending,
  error,
  inspection,
  onQueryChange,
  onInspect,
}: {
  agentId: string;
  query: string;
  pending: boolean;
  error: string | null;
  inspection: {
    query: string;
    hits: InspectionHit[];
    embeddingMode: 'openrouter' | 'stub';
  } | null;
  onQueryChange: (value: string) => void;
  onInspect: () => void;
}) {
  return (
    <section
      className="access-workbench knowledge-inspector"
      aria-labelledby="knowledge-inspector-title"
    >
      <div className="editor-section-heading">
        <h2 id="knowledge-inspector-title">Check what it finds</h2>
        <p className="muted">Ask a question and see which passages the agent would read.</p>
      </div>

      <form
        className="knowledge-inspector-form"
        onSubmit={(event) => {
          event.preventDefault();
          onInspect();
        }}
      >
        <label className="sr-only" htmlFor="knowledge-query">
          Question
        </label>
        <InputGroup className="knowledge-inspector-query">
          <InputGroupInput
            id="knowledge-query"
            name="query"
            maxLength={2000}
            value={query}
            onChange={(event) => {
              onQueryChange(event.currentTarget.value);
            }}
            placeholder="Ask about a product detail, policy or FAQ…"
            disabled={pending}
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              type="submit"
              variant="default"
              size="sm"
              disabled={pending || !query.trim()}
              aria-disabled={pending || !query.trim()}
            >
              {pending ? 'Searching…' : 'Search'}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </form>

      {error ? (
        <Alert variant="destructive" className="knowledge-inspector-error">
          <CircleAlert aria-hidden="true" />
          <AlertTitle>Search failed</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {!inspection ? null : (
        <div className="knowledge-results">
          <div className="knowledge-results-header">
            <h3>
              {inspection.hits.length
                ? `Found ${inspection.hits.length} passage${inspection.hits.length === 1 ? '' : 's'}`
                : 'No matching passages'}
            </h3>
            {inspection.embeddingMode === 'stub' && (
              <Badge variant="secondary">Local test search</Badge>
            )}
          </div>
          {!inspection.hits.length ? (
            <div className="knowledge-inspector-empty">
              <Search size={24} aria-hidden="true" />
              <p>
                No passages matched “{inspection.query}”. Try different wording or wait until its
                documents are ready.
              </p>
            </div>
          ) : (
            <ul className="knowledge-hit-list">
              {inspection.hits.map((hit, index) => (
                <li key={hit.chunkId} className="knowledge-hit">
                  <div className="knowledge-hit-header">
                    <div className="knowledge-hit-title">
                      <strong>{hit.sourceTitle}</strong>
                      <span className="knowledge-hit-rank">#{index + 1}</span>
                    </div>
                  </div>
                  <pre className="knowledge-hit-content">{hit.content}</pre>
                  <Collapsible className="knowledge-hit-details">
                    <CollapsibleTrigger className="knowledge-hit-details-trigger">
                      Details
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <dl className="knowledge-hit-detail-list">
                        <div>
                          <dt>Source</dt>
                          <dd>
                            <a
                              className="knowledge-source-link"
                              href={knowledgeSourceHref(agentId, hit.documentId)}
                              download
                            >
                              {hit.sourceFilename}
                            </a>
                          </dd>
                        </div>
                        {hit.section && (
                          <div>
                            <dt>Section</dt>
                            <dd>{hit.section}</dd>
                          </div>
                        )}
                        {hit.page !== null && (
                          <div>
                            <dt>Page</dt>
                            <dd>{hit.page}</dd>
                          </div>
                        )}
                        <div>
                          <dt>Score</dt>
                          <dd>
                            {hit.rankScore.toFixed(3)} overall
                            {hit.vectorScore !== null && ` · ${hit.vectorScore.toFixed(3)} meaning`}
                            {hit.textScore !== null && ` · ${hit.textScore.toFixed(3)} wording`}
                          </dd>
                        </div>
                        <div>
                          <dt>Offsets</dt>
                          <dd>
                            {hit.startOffset}–{hit.endOffset}
                          </dd>
                        </div>
                        {hit.reasons.length > 0 && (
                          <div>
                            <dt>Match</dt>
                            <dd>{hit.reasons.join(' · ')}</dd>
                          </div>
                        )}
                      </dl>
                    </CollapsibleContent>
                  </Collapsible>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
