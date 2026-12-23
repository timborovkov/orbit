import { notFound } from 'next/navigation';

import { z } from 'zod';

import { saveKnowledgeLibraryGrant } from '@/actions/knowledge';
import { AddKnowledge } from '@/app/add-knowledge';
import { DocumentRows } from '@/app/knowledge-documents';
import { KnowledgeDrop } from '@/app/knowledge-drop';
import { PendingRunRefresh } from '@/app/pending-run-refresh';
import { SettingSwitch } from '@/app/setting-switch';
import { EmptyState } from '@/components/empty-state';
import { Group } from '@/components/group';
import { PageHeading } from '@/components/page-heading';
import type { KnowledgeScope } from '@/lib/knowledge/types';
import {
  canReadPages,
  getKnowledgeLibrary,
  sharedDocumentsBlocked,
} from '@/lib/server/knowledge-queries';

export const dynamic = 'force-dynamic';

export default async function KnowledgeLibraryPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const [detail, linksReady] = await Promise.all([getKnowledgeLibrary(id.data), canReadPages()]);
  if (!detail) notFound();
  const { library, documents, agentAccess } = detail;
  const scope: KnowledgeScope = { kind: 'library', id: library.id };
  const blocked = sharedDocumentsBlocked();
  return (
    <main className="workspace-main" id="main" tabIndex={-1}>
      <div className="reading-column">
        <PageHeading title={library.name} trail={[{ href: '/knowledge', label: 'Knowledge' }]} />
        <KnowledgeDrop scope={scope} ready={!blocked}>
          <Group
            title="Documents"
            description={blocked}
            action={
              <AddKnowledge
                scope={scope}
                to={library.name}
                ready={!blocked}
                linksReady={linksReady}
              />
            }
          >
            {documents.length ? (
              <DocumentRows
                documents={documents}
                href={(documentId) => `/knowledge/${library.id}/${documentId}`}
              />
            ) : (
              <EmptyState>No documents yet. Add one, or drop files here.</EmptyState>
            )}
          </Group>
        </KnowledgeDrop>
        <Group title="Who can use it">
          {agentAccess.length ? (
            agentAccess.map((agent) => (
              <SettingSwitch
                key={agent.id}
                action={saveKnowledgeLibraryGrant}
                fields={{ agentId: agent.id, libraryId: library.id }}
                enabled={agent.granted}
                title={agent.name}
                description={
                  agent.granted && !agent.searches
                    ? 'Does not look things up yet. Switch that on in its brief.'
                    : undefined
                }
              />
            ))
          ) : (
            <EmptyState>There are no agents yet.</EmptyState>
          )}
        </Group>
      </div>
      <PendingRunRefresh
        active={documents.some(({ status }) => status === 'pending' || status === 'processing')}
      />
    </main>
  );
}
