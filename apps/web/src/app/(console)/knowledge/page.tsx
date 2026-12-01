import { Library } from 'lucide-react';

import { KnowledgeLibraryList } from '@/app/knowledge/library-list';
import { NewKnowledgeLibrary } from '@/app/knowledge/new-library';
import { LibraryEmpty, LibraryPageHeading } from '@/components/library-table';
import { listKnowledgeLibraries } from '@/lib/server/knowledge-queries';

export const dynamic = 'force-dynamic';

export default async function KnowledgePage() {
  const { items } = await listKnowledgeLibraries();
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <LibraryPageHeading
        title="Knowledge"
        description="Shared document libraries for agents."
        action={<NewKnowledgeLibrary />}
      />
      {items.length ? (
        <KnowledgeLibraryList items={items} />
      ) : (
        <LibraryEmpty
          icon={<Library />}
          title="No shared libraries yet"
          description="Create a library to upload documents and choose which agents can search them."
        />
      )}
    </main>
  );
}
