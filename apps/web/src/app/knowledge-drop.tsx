'use client';

import { type DragEvent, type ReactNode, useState } from 'react';

import { uploadKnowledge } from '@/actions/knowledge';
import { useAction } from '@/app/use-action';
import type { KnowledgeScope } from '@/lib/knowledge/types';

const holdsFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');

/** Lets files be dropped anywhere on a list of documents. */
export function KnowledgeDrop({
  scope,
  ready,
  children,
}: {
  scope: KnowledgeScope;
  ready: boolean;
  children: ReactNode;
}) {
  const [pending, run] = useAction();
  const [over, setOver] = useState(false);
  return (
    <div
      className="knowledge-drop"
      data-over={over || undefined}
      aria-busy={pending}
      onDragOver={(event) => {
        if (!holdsFiles(event)) return;
        event.preventDefault();
        if (ready && !pending) setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        if (!holdsFiles(event)) return;
        event.preventDefault();
        setOver(false);
        if (!ready || pending) return;
        const files = [...event.dataTransfer.files];
        run(async () => {
          for (const file of files) {
            const form = new FormData();
            form.set(scope.kind === 'agent' ? 'agentId' : 'libraryId', scope.id);
            form.set('file', file);
            const result = await uploadKnowledge(form);
            if ('error' in result) return { error: `${file.name}: ${result.error}` };
          }
          return { message: files.length === 1 ? 'Document added' : 'Documents added' };
        }, {});
      }}
    >
      {children}
    </div>
  );
}
