'use client';

import { useId, useState } from 'react';

import { Plus } from 'lucide-react';

import { addKnowledgeLink, uploadKnowledge } from '@/actions/knowledge';
import { KNOWLEDGE_ACCEPT } from '@/app/knowledge-shared';
import { useHydrated } from '@/app/use-hydrated';
import { EditPanel } from '@/components/edit-panel';
import { Segment } from '@/components/segment';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { type KnowledgeScope, maxKnowledgeUploadLabel } from '@/lib/knowledge/types';

type Kind = 'file' | 'text' | 'link';

/** Written text is kept as a file like every other document. */
function textAsFile(form: FormData) {
  const read = (name: string) => {
    const value = form.get(name);
    return typeof value === 'string' ? value : '';
  };
  const name = read('title')
    .replaceAll(/[^\p{L}\p{N}]+/gu, '-')
    .slice(0, 80);
  form.set('file', new File([read('text')], `${name || 'text'}.md`, { type: 'text/markdown' }));
  form.delete('text');
  return form;
}

/** The one way to add a document: a file, a text or the address of a page. */
export function AddKnowledge({
  scope,
  to,
  ready,
  linksReady,
}: {
  scope: KnowledgeScope;
  /** Whose documents these are, for a page that shows several. */
  to: string;
  ready: boolean;
  linksReady: boolean;
}) {
  const hydrated = useHydrated();
  const id = useId();
  const [kind, setKind] = useState<Kind>('file');
  return (
    <EditPanel
      title={`Add to ${to}`}
      saveLabel="Add"
      size={kind === 'text' ? 'wide' : 'default'}
      action={(form) =>
        kind === 'link'
          ? addKnowledgeLink(form)
          : uploadKnowledge(kind === 'text' ? textAsFile(form) : form)
      }
      onOpenChange={() => {
        setKind('file');
      }}
      trigger={
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!hydrated || !ready}
          aria-label={`Add to ${to}`}
        >
          <Plus size={15} aria-hidden="true" />
          Add
        </Button>
      }
    >
      <input
        type="hidden"
        name={scope.kind === 'agent' ? 'agentId' : 'libraryId'}
        value={scope.id}
      />
      <Segment
        label="What to add"
        value={kind}
        onChange={setKind}
        options={[
          { value: 'file', label: 'File' },
          { value: 'text', label: 'Text' },
          { value: 'link', label: 'Link' },
        ]}
      />
      {kind === 'file' && (
        <Field>
          <FieldLabel htmlFor={`${id}-file`}>File</FieldLabel>
          <Input id={`${id}-file`} name="file" type="file" accept={KNOWLEDGE_ACCEPT} required />
          <FieldDescription>
            PDF, Markdown or plain text, up to {maxKnowledgeUploadLabel}.
          </FieldDescription>
        </Field>
      )}
      {kind === 'text' && (
        <>
          <Field>
            <FieldLabel htmlFor={`${id}-title`}>Title</FieldLabel>
            <Input id={`${id}-title`} name="title" required maxLength={300} />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-text`}>Text</FieldLabel>
            <Textarea id={`${id}-text`} name="text" required rows={12} maxLength={500_000} />
          </Field>
        </>
      )}
      {kind === 'link' &&
        (linksReady ? (
          <Field>
            <FieldLabel htmlFor={`${id}-url`}>Address</FieldLabel>
            <Input
              id={`${id}-url`}
              name="url"
              type="url"
              required
              maxLength={2048}
              placeholder="https://"
            />
            <FieldDescription>
              Orbit reads this one page now. It does not follow later changes.
            </FieldDescription>
          </Field>
        ) : (
          <>
            <p className="muted">
              Reading web pages needs a Firecrawl key, which is not set up yet. Add the page as text
              instead.
            </p>
            {/* Nothing can be added until another kind is chosen. */}
            <input type="hidden" name="url" value="" />
          </>
        ))}
    </EditPanel>
  );
}
