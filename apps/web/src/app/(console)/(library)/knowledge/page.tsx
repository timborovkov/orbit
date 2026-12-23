import { AddKnowledge } from '@/app/add-knowledge';
import { DocumentRows } from '@/app/knowledge-documents';
import { KnowledgeDrop } from '@/app/knowledge-drop';
import { NewKnowledgeLibrary } from '@/app/new-knowledge-library';
import { PendingRunRefresh } from '@/app/pending-run-refresh';
import { EmptyState } from '@/components/empty-state';
import { Group } from '@/components/group';
import { LibraryHeading } from '@/components/library-heading';
import { SettingRow } from '@/components/setting-row';
import { Input } from '@/components/ui/input';
import {
  canReadPages,
  listKnowledgeLibraries,
  sharedDocumentsBlocked,
} from '@/lib/server/knowledge-queries';

export const dynamic = 'force-dynamic';

/** How many documents of one library show before the rest is a page away. */
const shown = 5;

export default async function KnowledgePage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const [libraries, linksReady, { q }] = await Promise.all([
    listKnowledgeLibraries(),
    canReadPages(),
    searchParams,
  ]);
  const query = typeof q === 'string' ? q.trim() : '';
  const fits = (text: string) => text.toLowerCase().includes(query.toLowerCase());
  const visible = libraries.flatMap((library) => {
    const documents = fits(library.name)
      ? library.documents
      : library.documents.filter(({ title }) => fits(title));
    return documents.length || fits(library.name) ? [{ ...library, found: documents }] : [];
  });
  const blocked = sharedDocumentsBlocked();
  return (
    <>
      <LibraryHeading
        title="Knowledge"
        description="Documents that several agents can look things up in."
        action={<NewKnowledgeLibrary />}
      />
      {libraries.length > 0 && (
        <form role="search" className="knowledge-find">
          <Input
            type="search"
            name="q"
            defaultValue={query}
            aria-label="Find a document"
            placeholder="Find a document"
          />
        </form>
      )}
      {blocked && <p className="knowledge-blocked">{blocked}</p>}
      {!libraries.length && (
        <EmptyState title="No libraries yet">
          A library holds documents that several agents use.
        </EmptyState>
      )}
      {libraries.length > 0 && !visible.length && (
        <EmptyState>Nothing is called “{query}”.</EmptyState>
      )}
      {visible.map(({ id, name, agents, documents, found }) => {
        const rows = query ? found : found.slice(0, shown);
        return (
          <KnowledgeDrop key={id} scope={{ kind: 'library', id }} ready={!blocked}>
            <Group
              title={name}
              status={agents.length ? `Used by ${agents.join(', ')}` : 'No agent uses it yet'}
              action={
                <AddKnowledge
                  scope={{ kind: 'library', id }}
                  to={name}
                  ready={!blocked}
                  linksReady={linksReady}
                />
              }
            >
              <DocumentRows
                documents={rows}
                href={(documentId) => `/knowledge/${id}/${documentId}`}
              />
              <SettingRow
                label={
                  rows.length < documents.length
                    ? `All ${documents.length} documents`
                    : `Open ${name}`
                }
                value={documents.length ? 'And who can use them' : 'No documents yet'}
                href={`/knowledge/${id}`}
              />
            </Group>
          </KnowledgeDrop>
        );
      })}
      <PendingRunRefresh
        active={libraries.some(({ documents }) =>
          documents.some(({ status }) => status === 'pending' || status === 'processing'),
        )}
      />
    </>
  );
}
