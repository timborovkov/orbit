import { knowledgeChunks, knowledgeDocuments } from '@/lib/schema';
import { demoKnowledgeDocuments } from '@/lib/seed/catalog';
import { demoTime } from '@/lib/seed/clock';
import { overwrite } from '@/lib/seed/overwrite';
import type { SeedModule } from '@/lib/seed/types';

/** Ready / failed knowledge docs with chunks for Knowledge UI demos (no object bytes). */
export const knowledgeModule: SeedModule = {
  name: 'knowledge',
  async apply({ tx, now }) {
    const docs = demoKnowledgeDocuments().map((doc) => {
      const createdAt = demoTime(now, doc.createdOffsetMs);
      const processedAt =
        doc.processedOffsetMs === null ? null : demoTime(now, doc.processedOffsetMs);
      return { ...doc, createdAt, processedAt };
    });
    await tx
      .insert(knowledgeDocuments)
      .values(
        docs.map((doc) => ({
          id: doc.id,
          agentId: doc.agentId,
          filename: doc.filename,
          title: doc.title,
          contentKind: doc.contentKind,
          mimeType: doc.mimeType,
          byteSize: doc.byteSize,
          objectKey: doc.objectKey,
          revision: doc.revision,
          processingToken: null,
          status: doc.status,
          error: doc.error,
          chunkCount: doc.chunks.length,
          embeddedCount: 0,
          contentHash: doc.contentHash,
          createdAt: doc.createdAt,
          updatedAt: doc.processedAt ?? doc.createdAt,
          processedAt: doc.processedAt,
        })),
      )
      .onConflictDoUpdate({
        target: knowledgeDocuments.id,
        set: overwrite(knowledgeDocuments, [
          'agentId',
          'filename',
          'title',
          'contentKind',
          'mimeType',
          'byteSize',
          'objectKey',
          'revision',
          'processingToken',
          'status',
          'error',
          'chunkCount',
          'embeddedCount',
          'contentHash',
          'createdAt',
          'updatedAt',
          'processedAt',
        ]),
      });
    await tx
      .insert(knowledgeChunks)
      .values(
        docs.flatMap((doc) =>
          doc.chunks.map((chunk) => ({
            id: chunk.id,
            documentId: doc.id,
            agentId: doc.agentId,
            chunkIndex: chunk.chunkIndex,
            content: chunk.content,
            contentHash: chunk.contentHash,
            sourceFilename: doc.filename,
            sourceTitle: doc.title,
            page: null,
            section: chunk.section,
            startOffset: chunk.startOffset,
            endOffset: chunk.endOffset,
            embedding: null,
            embeddingModel: null,
            embeddingDimensions: null,
            createdAt: doc.processedAt ?? doc.createdAt,
          })),
        ),
      )
      .onConflictDoUpdate({
        target: knowledgeChunks.id,
        set: overwrite(knowledgeChunks, [
          'documentId',
          'agentId',
          'chunkIndex',
          'content',
          'contentHash',
          'sourceFilename',
          'sourceTitle',
          'page',
          'section',
          'startOffset',
          'endOffset',
          'embedding',
          'embeddingModel',
          'embeddingDimensions',
          'createdAt',
        ]),
      });
  },
};
