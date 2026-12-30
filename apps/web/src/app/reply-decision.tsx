'use client';

import { useId, useState, useTransition } from 'react';

import { useRouter } from 'next/navigation';

import { reviewEmailReply } from '@/actions/email';
import { reviewDm } from '@/actions/x-dm';
import { useHydrated } from '@/app/use-hydrated';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';

/** An answer that waits: approve it as written, change it first, or keep it from going out. */
export function ReplyDecision({
  agentId,
  intentId,
  dmThreadId,
  draft,
  footer,
  blocked,
  note,
}: {
  agentId: string;
  intentId: string;
  /** Set for a private message on X; an email otherwise. */
  dmThreadId?: string;
  draft: string;
  /** What Orbit adds below the text. */
  footer?: string;
  /** Why it cannot be approved now. */
  blocked?: string | null;
  note?: string;
}) {
  const id = useId();
  const router = useRouter();
  const hydrated = useHydrated();
  const { toast } = useToast();
  const [edited, setEdited] = useState<string>();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const editing = edited !== undefined;

  function review(decision: 'approved' | 'rejected') {
    setError(undefined);
    startTransition(async () => {
      const text = decision === 'approved' ? (edited ?? draft) : undefined;
      try {
        const result = dmThreadId
          ? await reviewDm(dmForm({ agentId, intentId, threadId: dmThreadId, decision, text }))
          : await reviewEmailReply({ agentId, intentId, decision, draft: text });
        if ('error' in result && result.error) {
          setError(result.error);
          return;
        }
        toast(decision === 'approved' ? 'Approved' : 'Rejected. It is not sent.');
        // The decision is about to disappear, so a keyboard keeps its place on the answer.
        document.getElementById(id)?.closest<HTMLElement>('article')?.focus();
        router.refresh();
      } catch {
        setError('Unable to save the decision. Check your connection and try again.');
      }
    });
  }

  return (
    <div className="reply-decision" id={id}>
      <AnswerText draft={draft} edited={edited} disabled={pending} onChange={setEdited} />
      {footer && <p className="muted">{footer}</p>}
      {blocked && <p className="reply-blocked">{blocked}</p>}
      {!blocked && note && <p className="muted">{note}</p>}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      <div className="reply-actions">
        <Button
          type="button"
          size="sm"
          disabled={!hydrated || pending || Boolean(blocked) || (editing && !edited.trim())}
          onClick={() => {
            review('approved');
          }}
        >
          {pending ? 'Working…' : editing ? 'Approve with edits' : 'Approve'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!hydrated || pending}
          onClick={() => {
            setEdited(editing ? undefined : draft);
          }}
        >
          {editing ? 'Cancel edit' : 'Edit'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!hydrated || pending}
          onClick={() => {
            review('rejected');
          }}
        >
          Reject
        </Button>
      </div>
    </div>
  );
}

/** The text as it is written, or a field to change it in. */
function AnswerText({
  draft,
  edited,
  disabled,
  onChange,
}: {
  draft: string;
  edited?: string;
  disabled: boolean;
  onChange: (text: string) => void;
}) {
  if (edited === undefined) return <p className="conversation-text">{draft}</p>;
  return (
    <Textarea
      aria-label="Edit the answer"
      value={edited}
      rows={6}
      maxLength={8000}
      disabled={disabled}
      // Opened by the administrator to write in it.
      ref={(field) => {
        if (field && !field.dataset.opened) {
          field.dataset.opened = 'true';
          field.focus();
        }
      }}
      onChange={(event) => {
        onChange(event.target.value);
      }}
    />
  );
}

function dmForm({
  text,
  ...fields
}: {
  agentId: string;
  intentId: string;
  threadId: string;
  decision: string;
  text?: string;
}) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  if (text !== undefined) form.set('draft', text);
  return form;
}
