import { z } from 'zod';

import { agentLinks } from '@/lib/agent-links';
import type { KnowledgeContentKind, KnowledgeDocumentStatus } from '@/lib/knowledge/types';

export const knowledgeSourceSchema = z.object({
  id: z.number().int().positive(),
  documentId: z.string().optional(),
  sourceFilename: z.string(),
  page: z.number().nullable(),
  section: z.string().nullable(),
  content: z.string(),
});

export function knowledgeSourceHref(agentId: string, documentId?: string) {
  if (!documentId || !z.uuid().safeParse(documentId).success) return undefined;
  return agentLinks.document(agentId, documentId);
}

export interface InspectionHit {
  chunkId: string;
  documentId: string;
  content: string;
  sourceFilename: string;
  sourceTitle: string;
  page: number | null;
  section: string | null;
  startOffset: number;
  endOffset: number;
  vectorScore: number | null;
  textScore: number | null;
  rankScore: number;
  reasons: string[];
}

export const KNOWLEDGE_ACCEPT =
  '.pdf,.md,.markdown,.txt,.faq,application/pdf,text/markdown,text/plain,text/x-faq';

/** Whether a document can be used, in words. */
export function documentState({
  status,
  error,
}: {
  status: KnowledgeDocumentStatus;
  error: string | null;
}) {
  if (status === 'ready') return { text: 'Ready' };
  if (status === 'failed')
    return { text: `Could not be read${error ? `: ${error}` : ''}`, problem: true };
  return { text: 'Reading…', busy: true };
}

export const knowledgeKindLabels: Record<KnowledgeContentKind, string> = {
  pdf: 'PDF',
  markdown: 'Markdown',
  plain: 'Text',
  faq: 'FAQ',
};

export function formatKnowledgeBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
