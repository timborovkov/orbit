import { notFound } from 'next/navigation';

import { z } from 'zod';

import { KnowledgeDocument } from '@/app/knowledge-document';
import { agentLinks } from '@/lib/agent-links';
import { getKnowledgeDocument } from '@/lib/server/knowledge-queries';
import { storageConfigured } from '@/lib/storage/objects';

/** One of the agent's own documents. */
export default async function AgentDocumentPage({
  params,
}: {
  params: Promise<{ id: string; documentId: string }>;
}) {
  const { id, documentId } = await params;
  if (!z.uuid().safeParse(documentId).success) notFound();
  const scope = { kind: 'agent', id } as const;
  const detail = await getKnowledgeDocument(scope, documentId);
  if (!detail) notFound();
  return (
    <KnowledgeDocument
      scope={scope}
      detail={detail}
      level="h2"
      trail={[{ href: agentLinks.brief(id, 'knowledge'), label: 'What it knows' }]}
      download={agentLinks.document(id, documentId)}
      ready={storageConfigured()}
    />
  );
}
