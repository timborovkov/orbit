'use client';

import { useId } from 'react';

import { Plus } from 'lucide-react';

import { createKnowledgeLibrary } from '@/actions/knowledge';
import { useHydrated } from '@/app/use-hydrated';
import { EditPanel } from '@/components/edit-panel';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

export function NewKnowledgeLibrary() {
  const hydrated = useHydrated();
  const id = useId();
  return (
    <EditPanel
      title="New library"
      saveLabel="Create library"
      action={createKnowledgeLibrary}
      trigger={
        <Button type="button" disabled={!hydrated}>
          <Plus size={16} aria-hidden="true" />
          New library
        </Button>
      }
    >
      <Field>
        <FieldLabel htmlFor={id}>Name</FieldLabel>
        <Input id={id} name="name" required maxLength={120} placeholder="Employee handbook" />
      </Field>
    </EditPanel>
  );
}
