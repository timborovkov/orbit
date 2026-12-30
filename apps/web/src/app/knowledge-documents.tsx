import { FileText } from 'lucide-react';

import { documentState } from '@/app/knowledge-shared';
import { SettingRow } from '@/components/setting-row';
import type { KnowledgeDocumentStatus } from '@/lib/knowledge/types';

/** Documents by name, each with whether it can be used. */
export function DocumentRows({
  documents,
  href,
}: {
  documents: {
    id: string;
    title: string;
    status: KnowledgeDocumentStatus;
    error: string | null;
  }[];
  href: (documentId: string) => string;
}) {
  return documents.map((document) => {
    const { text, problem } = documentState(document);
    return (
      <SettingRow
        key={document.id}
        icon={<FileText size={18} />}
        label={document.title}
        value={text}
        problem={problem}
        href={href(document.id)}
      />
    );
  });
}
