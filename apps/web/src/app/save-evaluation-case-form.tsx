'use client';

import type { ReactElement } from 'react';

import { saveCase } from '@/actions/evaluation';
import { MoreOptions } from '@/app/more-options';
import { EditPanel, type EditPanelProps } from '@/components/edit-panel';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

/** Keeps something the agent received as a test case, to try versions on it later. */
export function SaveCaseForm({
  agentId,
  sourceKind,
  sourceId,
  defaultTitle,
  trigger = (
    <Button type="button" size="sm" variant="outline">
      Save as a test case
    </Button>
  ),
  open,
  onOpenChange,
}: {
  agentId: string;
  sourceKind: 'run' | 'session' | 'email';
  sourceId: string;
  defaultTitle: string;
  /** Without one, `open` says when it shows. */
  trigger?: ReactElement | null;
} & Pick<EditPanelProps, 'open' | 'onOpenChange'>) {
  return (
    <EditPanel
      title="Save as a test case"
      description="Later you can see how two briefs answer the same thing."
      trigger={trigger ?? undefined}
      open={open}
      onOpenChange={onOpenChange}
      action={async (form) => {
        const result = await saveCase(form);
        return 'error' in result
          ? { error: result.error }
          : { message: 'Saved. You find it in Settings, Test cases.' };
      }}
    >
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="sourceKind" value={sourceKind} />
      <input type="hidden" name="sourceId" value={sourceId} />
      <Field>
        <FieldLabel htmlFor="case-title">Name</FieldLabel>
        <Input id="case-title" name="title" defaultValue={defaultTitle} maxLength={200} required />
      </Field>
      <MoreOptions>
        <Field>
          <FieldLabel htmlFor="case-fixtures">Saved tool answers</FieldLabel>
          <Textarea
            id="case-fixtures"
            name="fixtures"
            rows={5}
            maxLength={64000}
            aria-describedby="case-fixtures-hint"
            placeholder={
              '[{"tool":"treg.people.search","input":{"q":"fixture"},"output":{"untrustedResult":"[]"}}]'
            }
          />
          <FieldDescription id="case-fixtures-hint">
            JSON. Each answer belongs to one tool with exactly this input, and both briefs get it.
          </FieldDescription>
        </Field>
      </MoreOptions>
    </EditPanel>
  );
}
