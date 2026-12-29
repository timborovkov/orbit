import 'server-only';

import { and, asc, count, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';

import { getAdminEmail, requireAdmin } from '@/lib/auth';
import { db, sqlClient } from '@/lib/db';
import { KNOWLEDGE_SEARCH_TOOL, type KnowledgeScope } from '@/lib/knowledge/types';
import { knowledgeVisibleToAgent } from '@/lib/runtime/knowledge/access';
import { workspaceKnowledgeIndexingConfigured } from '@/lib/runtime/knowledge/provider';
import { firecrawlKeySource } from '@/lib/runtime/research/settings';
import {
  agents,
  firecrawlCredentials,
  knowledgeChunks,
  knowledgeDocuments,
  knowledgeLibraries,
  knowledgeLibraryGrants,
} from '@/lib/schema';
import { storageConfigured } from '@/lib/storage/objects';

/** Why shared libraries cannot take documents here, if they cannot. */
export function sharedDocumentsBlocked() {
  if (!storageConfigured())
    return 'Documents need file storage, which is not set up on this server.';
  return workspaceKnowledgeIndexingConfigured()
    ? undefined
    : 'Shared documents need the shared AI key, which is not set up on this server.';
}

/** Whether a web page can be read, with the agent's own access or the shared one. */
export async function canReadPages(agentId?: string) {
  await requireAdmin();
  const own = agentId
    ? await db().$count(firecrawlCredentials, eq(firecrawlCredentials.agentId, agentId))
    : 0;
  return firecrawlKeySource(own > 0) !== 'missing';
}

const shownPassages = 10;

const documentFields = {
  id: knowledgeDocuments.id,
  filename: knowledgeDocuments.filename,
  title: knowledgeDocuments.title,
  contentKind: knowledgeDocuments.contentKind,
  byteSize: knowledgeDocuments.byteSize,
  status: knowledgeDocuments.status,
  error: knowledgeDocuments.error,
  chunkCount: knowledgeDocuments.chunkCount,
  createdAt: knowledgeDocuments.createdAt,
  updatedAt: knowledgeDocuments.updatedAt,
  processedAt: knowledgeDocuments.processedAt,
};

const ownedBy = (scope: KnowledgeScope) =>
  scope.kind === 'agent'
    ? eq(knowledgeDocuments.agentId, scope.id)
    : eq(knowledgeDocuments.libraryId, scope.id);

function documentsFor(scope: KnowledgeScope) {
  return db()
    .select(documentFields)
    .from(knowledgeDocuments)
    .where(ownedBy(scope))
    .orderBy(desc(knowledgeDocuments.createdAt));
}

export async function listKnowledgeDocuments(agentId: string) {
  await requireAdmin();
  return documentsFor({ kind: 'agent', id: agentId });
}

/** Documents of the agent's own that could not be read. */
export async function countFailedDocuments(agentId: string) {
  await requireAdmin();
  return db().$count(
    knowledgeDocuments,
    and(eq(knowledgeDocuments.agentId, agentId), eq(knowledgeDocuments.status, 'failed')),
  );
}

export async function listKnowledgeLibraries() {
  await requireAdmin();
  const [libraries, documents, grants] = await Promise.all([
    db()
      .select({ id: knowledgeLibraries.id, name: knowledgeLibraries.name })
      .from(knowledgeLibraries)
      .orderBy(asc(knowledgeLibraries.name), asc(knowledgeLibraries.id)),
    db()
      .select({
        id: knowledgeDocuments.id,
        libraryId: knowledgeDocuments.libraryId,
        title: knowledgeDocuments.title,
        status: knowledgeDocuments.status,
        error: knowledgeDocuments.error,
      })
      .from(knowledgeDocuments)
      .where(isNotNull(knowledgeDocuments.libraryId))
      .orderBy(desc(knowledgeDocuments.createdAt)),
    db()
      .select({ libraryId: knowledgeLibraryGrants.libraryId, agent: agents.name })
      .from(knowledgeLibraryGrants)
      .innerJoin(agents, eq(agents.id, knowledgeLibraryGrants.agentId))
      .orderBy(asc(agents.name)),
  ]);
  return libraries.map((library) => ({
    ...library,
    documents: documents.filter(({ libraryId }) => libraryId === library.id),
    agents: grants.filter(({ libraryId }) => libraryId === library.id).map(({ agent }) => agent),
  }));
}

export async function getKnowledgeLibrary(libraryId: string) {
  await requireAdmin();
  const [library] = await db()
    .select()
    .from(knowledgeLibraries)
    .where(eq(knowledgeLibraries.id, libraryId));
  if (!library) return null;

  const [documents, agentAccess] = await Promise.all([
    documentsFor({ kind: 'library', id: libraryId }),
    db()
      .select({
        id: agents.id,
        name: agents.name,
        tools: agents.enabledTools,
        granted: sql<boolean>`EXISTS (
          SELECT 1 FROM knowledge_library_grants AS membership
          WHERE membership.library_id = ${libraryId} AND membership.agent_id = ${agents}.id
        )`,
      })
      .from(agents)
      .where(isNull(agents.archivedAt))
      .orderBy(asc(agents.name), asc(agents.id)),
  ]);
  return {
    library,
    documents,
    agentAccess: agentAccess.map(({ tools, ...agent }) => ({
      ...agent,
      searches: tools.includes(KNOWLEDGE_SEARCH_TOOL),
    })),
  };
}

export async function listGrantedKnowledgeLibraries(agentId: string) {
  await requireAdmin();
  return db()
    .select({
      id: knowledgeLibraries.id,
      name: knowledgeLibraries.name,
      documentCount: count(knowledgeDocuments.id),
      readyCount:
        sql<number>`count(*) FILTER (WHERE ${knowledgeDocuments.status} = 'ready')`.mapWith(Number),
      pendingCount: sql<number>`count(*) FILTER (
        WHERE ${knowledgeDocuments.status} IN ('pending', 'processing')
      )`.mapWith(Number),
      updatedAt: sql<string | null>`max(${knowledgeDocuments.updatedAt})::text`,
    })
    .from(knowledgeLibraryGrants)
    .innerJoin(knowledgeLibraries, eq(knowledgeLibraryGrants.libraryId, knowledgeLibraries.id))
    .leftJoin(knowledgeDocuments, eq(knowledgeDocuments.libraryId, knowledgeLibraries.id))
    .where(eq(knowledgeLibraryGrants.agentId, agentId))
    .groupBy(knowledgeLibraries.id)
    .orderBy(asc(knowledgeLibraries.name), asc(knowledgeLibraries.id));
}

/** A document with the beginning of what was read from it. */
export async function getKnowledgeDocument(scope: KnowledgeScope, documentId: string) {
  await requireAdmin();
  const [document] = await db()
    .select(documentFields)
    .from(knowledgeDocuments)
    .where(and(eq(knowledgeDocuments.id, documentId), ownedBy(scope)));
  if (!document) return null;
  const passages = await db()
    .select({
      id: knowledgeChunks.id,
      content: knowledgeChunks.content,
      page: knowledgeChunks.page,
      section: knowledgeChunks.section,
    })
    .from(knowledgeChunks)
    .where(eq(knowledgeChunks.documentId, documentId))
    .orderBy(asc(knowledgeChunks.chunkIndex))
    .limit(shownPassages);
  return { document, passages };
}

export async function getKnowledgeSource(agentId: string, documentId: string) {
  if (!(await getAdminEmail())) return null;
  const client = sqlClient();
  const [source] = await client<{ objectKey: string; filename: string; mimeType: string }[]>`
    SELECT object_key AS "objectKey", filename, mime_type AS "mimeType"
    FROM knowledge_documents AS document
    WHERE document.id = ${documentId} AND ${knowledgeVisibleToAgent(client, agentId)}
  `;
  return source ?? null;
}
