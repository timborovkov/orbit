import { Library } from 'lucide-react';

import { KnowledgeLibraryList } from '@/app/knowledge/library-list';
import { NewKnowledgeLibrary } from '@/app/knowledge/new-library';
import { EmptyState } from '@/components/empty-state';
import { LibraryHeading } from '@/components/library-table';
import { listKnowledgeLibraries } from '@/lib/server/knowledge-queries';

export const dynamic = 'force-dynamic';

export default async function KnowledgePage() {
  const { items } = await listKnowledgeLibraries();
  return (
    <>
      <LibraryHeading
        title="Knowledge"
        description="Documents that several agents may search."
        action={<NewKnowledgeLibrary />}
      />
      {items.length ? (
        <KnowledgeLibraryList items={items} />
      ) : (
        <EmptyState icon={<Library />} title="No shared libraries yet">
          Create a library to upload documents and choose which agents can search them.
        </EmptyState>
      )}
    </>
  );
}
