import { AddedDocumentActions } from '@/app/knowledge-document-actions';
import { documentState, formatKnowledgeBytes, knowledgeKindLabels } from '@/app/knowledge-shared';
import { Clock, Moment } from '@/app/moment';
import { PendingRunRefresh } from '@/app/pending-run-refresh';
import { PageHeading } from '@/components/page-heading';
import type { KnowledgeScope } from '@/lib/knowledge/types';
import type { getKnowledgeDocument } from '@/lib/server/knowledge-queries';

/** One document: whether it can be used, what was read from it, and what can be done with it. */
export function KnowledgeDocument({
  scope,
  detail: { document, passages },
  level,
  trail,
  download,
  ready,
}: {
  scope: KnowledgeScope;
  detail: NonNullable<Awaited<ReturnType<typeof getKnowledgeDocument>>>;
  level?: 'h1' | 'h2';
  trail: { href: string; label: string }[];
  download?: string;
  /** Whether files can be stored and read here at all. */
  ready: boolean;
}) {
  const state = documentState(document);
  const now = new Date().toISOString();
  const more = document.chunkCount - passages.length;
  return (
    <div className="reading-column">
      <PageHeading
        level={level}
        title={document.title}
        trail={trail}
        description={
          <span role="status" data-problem={state.problem}>
            {state.text}
          </span>
        }
        action={
          <AddedDocumentActions
            scope={scope}
            document={{ id: document.id, title: document.title, failed: Boolean(state.problem) }}
            back={trail.at(-1)?.href ?? '/knowledge'}
            download={download}
            ready={ready}
          />
        }
      />
      <p className="muted knowledge-facts">
        {knowledgeKindLabels[document.contentKind]} · {document.filename} ·{' '}
        {formatKnowledgeBytes(document.byteSize)} · updated{' '}
        <Clock now={now}>
          <Moment at={document.updatedAt.toISOString()} as="sentence" />
        </Clock>
      </p>
      {passages.length > 0 && (
        <section className="knowledge-passages" aria-label="What was read">
          {passages.map(({ id, content, page, section }) => (
            <article key={id}>
              {(section || page !== null) && (
                <h3>{[section, page !== null && `Page ${page}`].filter(Boolean).join(' · ')}</h3>
              )}
              <p className="preserve-text">{content}</p>
            </article>
          ))}
          {more > 0 && (
            <p className="muted">
              And {more} more {more === 1 ? 'passage' : 'passages'} in the file.
            </p>
          )}
        </section>
      )}
      <PendingRunRefresh active={Boolean(state.busy)} />
    </div>
  );
}
