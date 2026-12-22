'use client';

import { useId, useState, useTransition } from 'react';

import { Search } from 'lucide-react';

import { inspectKnowledge } from '@/actions/knowledge';
import { type InspectionHit, knowledgeSourceHref } from '@/app/knowledge-shared';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group';

/** One question, and the passages the agent would read to answer it. */
export function KnowledgeCheck({
  agentId,
  name,
  revision,
}: {
  agentId: string;
  name: string;
  /** Changes with the documents, after which an earlier result no longer holds. */
  revision: string;
}) {
  const heading = useId();
  const [pending, startTransition] = useTransition();
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string>();
  const [found, setFound] = useState<{
    revision: string;
    query: string;
    hits: InspectionHit[];
    embeddingMode: 'openrouter' | 'stub';
  }>();
  const result = found?.revision === revision ? found : undefined;

  return (
    <section className="knowledge-check" aria-labelledby={heading}>
      <h2 id={heading}>See what {name} would find</h2>
      <form
        action={(form) => {
          startTransition(async () => {
            setError(undefined);
            setFound(undefined);
            try {
              const answer = await inspectKnowledge(form);
              if ('inspection' in answer && answer.inspection)
                setFound({ revision, ...answer.inspection });
              else setError(answer.error);
            } catch {
              setError('The search did not work. Try again.');
            }
          });
        }}
      >
        <input type="hidden" name="agentId" value={agentId} />
        <InputGroup>
          <InputGroupAddon align="inline-start">
            <Search size={16} aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            name="query"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
            aria-label="Question"
            maxLength={2000}
            required
            readOnly={pending}
            placeholder="Ask a question from your documents"
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton type="submit" size="sm" variant="outline" disabled={pending}>
              {pending ? 'Searching…' : 'Search'}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </form>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <div className="knowledge-found">
          <p className="muted" role="status">
            {result.hits.length
              ? `${result.hits.length} ${result.hits.length === 1 ? 'passage' : 'passages'}, best match first${result.embeddingMode === 'stub' ? ' (local test search)' : ''}`
              : `Nothing fits “${result.query}”. Try other words, or wait until every document is ready.`}
          </p>
          {result.hits.map((hit) => (
            <article key={hit.chunkId}>
              <h3>{hit.sourceTitle}</h3>
              <p className="preserve-text">{hit.content}</p>
              <details>
                <summary>Details</summary>
                <dl>
                  <dt>File</dt>
                  <dd>
                    <a href={knowledgeSourceHref(agentId, hit.documentId)} download>
                      {hit.sourceFilename}
                    </a>
                  </dd>
                  {hit.section && (
                    <>
                      <dt>Section</dt>
                      <dd>{hit.section}</dd>
                    </>
                  )}
                  {hit.page !== null && (
                    <>
                      <dt>Page</dt>
                      <dd>{hit.page}</dd>
                    </>
                  )}
                  <dt>Score</dt>
                  <dd>
                    {[
                      `${hit.rankScore.toFixed(3)} overall`,
                      hit.vectorScore !== null && `${hit.vectorScore.toFixed(3)} meaning`,
                      hit.textScore !== null && `${hit.textScore.toFixed(3)} wording`,
                      ...hit.reasons,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </dd>
                  <dt>Position</dt>
                  <dd>
                    {hit.startOffset}–{hit.endOffset}
                  </dd>
                </dl>
              </details>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
