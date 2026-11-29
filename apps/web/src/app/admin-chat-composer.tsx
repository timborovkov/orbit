'use client';

import { useActionState } from 'react';

import Link from 'next/link';

import { sendAdminQuestion } from '@/actions/admin-chat';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';

export function AdminChatComposer({
  agentId,
  runId,
  lastTurn,
  disabled,
}: {
  agentId: string;
  runId?: string;
  lastTurn: string | null;
  disabled: boolean;
}) {
  const [state, submit, sending] = useActionState(sendAdminQuestion, {
    question: runId ? 'Why did you make this decision?' : '',
    error: '',
  });
  return (
    <form className="grid gap-3" action={submit}>
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="lastTurn" value={lastTurn ?? ''} />
      {runId && (
        <div className="flex flex-wrap items-center gap-3">
          <input type="hidden" name="runId" value={runId} />
          <Link className="person-source-link" href={`/agents/${agentId}?run=${runId}`}>
            Discussing run {runId.slice(0, 8)}
          </Link>
          <Link className="person-source-link" href={`/agents/${agentId}/chat`}>
            Remove run
          </Link>
        </div>
      )}
      <Field>
        <FieldLabel htmlFor="admin-question">Your message</FieldLabel>
        <Textarea
          id="admin-question"
          name="question"
          defaultValue={state.question}
          maxLength={4000}
          required
          disabled={sending}
          rows={3}
          placeholder="What made you choose your last action?"
        />
      </Field>
      {state.error && (
        <p role="alert" className="form-error">
          {state.error}
        </p>
      )}
      <Button type="submit" className="justify-self-end" disabled={disabled || sending}>
        {sending ? 'Sending…' : 'Send message'}
      </Button>
    </form>
  );
}
