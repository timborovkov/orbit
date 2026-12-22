import { notFound } from 'next/navigation';

import { z } from 'zod';

import { KnowledgeDocument } from '@/app/knowledge-document';
import {
  getKnowledgeDocument,
  getKnowledgeLibrary,
  sharedDocumentsBlocked,
} from '@/lib/server/knowledge-queries';

/** One document of a shared library. */
export default async function SharedDocumentPage({
  params,
}: {
  params: Promise<{ id: string; documentId: string }>;
}) {
  const key = z.object({ id: z.uuid(), documentId: z.uuid() }).safeParse(await params);
  if (!key.success) notFound();
  const { id, documentId } = key.data;
  const scope = { kind: 'library', id } as const;
  const [shared, detail] = await Promise.all([
    getKnowledgeLibrary(id),
    getKnowledgeDocument(scope, documentId),
  ]);
  if (!shared || !detail) notFound();
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <KnowledgeDocument
        scope={scope}
        detail={detail}
        trail={[
          { href: '/knowledge', label: 'Knowledge' },
          { href: `/knowledge/${id}`, label: shared.library.name },
        ]}
        ready={!sharedDocumentsBlocked()}
      />
    </main>
  );
}
