'use client';

import { useId, useState, useTransition } from 'react';

import { saveCase } from '@/actions/evaluation';
import { Field, FieldError, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SubmitButton } from '@/components/ui/submit-button';

function ReplayFixtures() {
  return (
    <details>
      <summary>Optional replay fixtures</summary>
      <label className="grid gap-2">
        Tool responses
        <textarea
          name="fixtures"
          rows={3}
          maxLength={64000}
          placeholder={
            '[{"tool":"treg.people.search","input":{"q":"fixture"},"output":{"untrustedResult":"[]"}}]'
          }
        />
      </label>
      <p className="muted">
        Each response matches a tool and its exact input. Saved responses are used for both
        versions.
      </p>
    </details>
  );
}

/** Keeps something the agent received as a case, to compare versions on it later. */
export function SaveCaseForm({
  agentId,
  sourceKind,
  sourceId,
  defaultTitle,
}: {
  agentId: string;
  sourceKind: 'run' | 'session' | 'email';
  sourceId: string;
  defaultTitle: string;
}) {
  const formId = useId();
  const [state, setState] = useState<{ error?: string; message?: string }>({});
  const [pending, startTransition] = useTransition();
  return (
    <form
      className="save-evaluation-case"
      action={(data) => {
        startTransition(async () => {
          setState({});
          const result = await saveCase(data);
          if ('error' in result && result.error) {
            setState({ error: result.error });
            return;
          }
          setState({ message: 'Saved as evaluation case.' });
        });
      }}
    >
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="sourceKind" value={sourceKind} />
      <input type="hidden" name="sourceId" value={sourceId} />
      <Field data-invalid={state.error ? true : undefined}>
        <FieldLabel htmlFor={`${formId}-title`}>Case title</FieldLabel>
        <Input
          id={`${formId}-title`}
          name="title"
          defaultValue={defaultTitle}
          maxLength={200}
          required
        />
        {state.error && <FieldError>{state.error}</FieldError>}
      </Field>
      <ReplayFixtures />
      {state.message && <p role="status">{state.message}</p>}
      <SubmitButton disabled={pending} pendingLabel="Saving…" size="sm" variant="outline">
        {pending ? 'Saving…' : 'Save as case'}
      </SubmitButton>
    </form>
  );
}
