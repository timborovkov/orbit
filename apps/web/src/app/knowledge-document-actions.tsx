'use client';

import { useRef, useState } from 'react';

import { useRouter } from 'next/navigation';

import { MoreHorizontal, RefreshCw } from 'lucide-react';

import { deleteKnowledge, replaceKnowledge, reprocessKnowledge } from '@/actions/knowledge';
import { KNOWLEDGE_ACCEPT } from '@/app/knowledge-shared';
import { useAction } from '@/app/use-action';
import { useHydrated } from '@/app/use-hydrated';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useToast } from '@/components/ui/toast';
import type { KnowledgeScope } from '@/lib/knowledge/types';

/** What can be done with a document that is already there. */
export function AddedDocumentActions({
  scope,
  document,
  back,
  download,
  ready,
}: {
  scope: KnowledgeScope;
  document: { id: string; title: string; failed: boolean };
  back: string;
  download?: string;
  ready: boolean;
}) {
  const hydrated = useHydrated();
  const router = useRouter();
  const { toast } = useToast();
  const [pending, run] = useAction();
  const [deleting, setDeleting] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const fields = {
    [scope.kind === 'agent' ? 'agentId' : 'libraryId']: scope.id,
    documentId: document.id,
  };
  const readAgain = () => {
    run(reprocessKnowledge, fields);
  };

  return (
    <>
      {document.failed && (
        <Button
          type="button"
          variant="outline"
          disabled={!hydrated || pending || !ready}
          onClick={readAgain}
        >
          <RefreshCw size={15} aria-hidden="true" />
          Try again
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            disabled={!hydrated || pending}
            aria-label={`Actions for ${document.title}`}
          >
            <MoreHorizontal size={16} aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {download && (
            <DropdownMenuItem asChild>
              <a href={download} download>
                Download
              </a>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem disabled={!ready} onSelect={() => file.current?.click()}>
            Replace with another file…
          </DropdownMenuItem>
          {!document.failed && (
            <DropdownMenuItem disabled={!ready} onSelect={readAgain}>
              Read it again
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => {
              setDeleting(true);
            }}
          >
            Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <input
        ref={file}
        type="file"
        hidden
        aria-label="Replacement file"
        accept={KNOWLEDGE_ACCEPT}
        onChange={(event) => {
          const chosen = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!chosen) return;
          const form = new FormData();
          for (const [name, value] of Object.entries(fields)) form.set(name, value);
          form.set('file', chosen);
          run(replaceKnowledge, form);
        }}
      />
      <ConfirmDialog
        open={deleting}
        title={`Delete “${document.title}”?`}
        description={
          scope.kind === 'agent'
            ? 'The agent can no longer look anything up in it.'
            : 'Every agent that uses this library loses it.'
        }
        confirmLabel="Delete"
        pendingLabel="Deleting…"
        onClose={() => {
          setDeleting(false);
        }}
        onConfirm={async () => {
          const form = new FormData();
          for (const [name, value] of Object.entries(fields)) form.set(name, value);
          try {
            const result = await deleteKnowledge(form);
            if ('error' in result && result.error) {
              toast(result.error, { variant: 'error' });
              return;
            }
            toast('Document deleted');
            router.replace(back);
          } catch {
            toast('Unable to delete the document. Try again.', { variant: 'error' });
          }
        }}
      />
    </>
  );
}
