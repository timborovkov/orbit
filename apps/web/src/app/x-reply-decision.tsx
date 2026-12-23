'use client';

import { type FormEvent, useState, useTransition } from 'react';

import { useRouter } from 'next/navigation';

import { ArrowUpRight, Copy } from 'lucide-react';

import { submitXReplyReview } from '@/actions/manual-x-reply-review';
import { EditPanel } from '@/components/edit-panel';
import { ExternalLink } from '@/components/external-link';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import { manualReplyDraft } from '@/lib/runtime/x/manual-reply-input';
import type { XReplyConversation } from '@/lib/server/manual-x-reply-reviews';

type Draft = XReplyConversation['drafts'][number];
type Operation = 'edit' | 'open' | 'posted' | 'rejected' | 'dismissed';

/** A reply the administrator posts on X by hand, then says what became of it. */
export function XReplyDecision({ agentId, draft }: { agentId: string; draft: Draft }) {
  const router = useRouter();
  const { toast } = useToast();
  const [busy, startTransition] = useTransition();
  const [acknowledged, setAcknowledged] = useState(0);
  const [error, setError] = useState<string>();
  const [composer, setComposer] = useState<string>();
  const [edited, setEdited] = useState<string>();
  const body = draft.edited ?? draft.original;
  const text = edited ?? body;
  const editing = edited !== undefined;
  const valid = manualReplyDraft.safeParse(text).success;
  const mustConfirm = draft.siblingsPosted > acknowledged;

  function send(operation: Operation, form = new FormData()) {
    form.set('agentId', agentId);
    form.set('reviewId', draft.id);
    form.set('revision', String(draft.revision));
    form.set('acknowledged', String(acknowledged));
    form.set('operation', operation);
    return submitXReplyReview(form);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The panels below are forms of their own, which bubble through React.
    if (event.target !== event.currentTarget || busy) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const open = submitter?.getAttribute('value') === 'open';
    const form = new FormData();
    form.set('text', text);
    setError(undefined);
    setComposer(undefined);
    // A window opened after waiting for the server counts as a pop-up, so it opens empty first.
    const opened = open ? window.open('', '_blank') : null;
    if (opened) opened.opener = null;
    startTransition(async () => {
      try {
        const result = await send(open ? 'open' : 'edit', form);
        if (result.error) {
          opened?.close();
          setError(result.error);
          router.refresh();
          return;
        }
        if (result.href) {
          if (opened && !opened.closed) opened.location.replace(result.href);
          else setComposer(result.href);
          router.refresh();
          return;
        }
        if (result.message) toast(result.message);
      } catch {
        opened?.close();
        setError('Could not confirm the update. Reload the page to see what was saved.');
      }
    });
  }

  return (
    <form className="reply-decision" onSubmit={submit} aria-busy={busy}>
      <ReplyText
        id={`draft-${draft.id}`}
        body={body}
        edited={edited}
        valid={valid}
        onChange={setEdited}
      />
      <RepliedBefore
        posted={draft.siblingsPosted}
        confirmed={!mustConfirm}
        onConfirm={setAcknowledged}
      />
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      {composer && (
        <ExternalLink className="person-source-link" href={composer}>
          Continue on X
        </ExternalLink>
      )}
      <div className="reply-actions">
        <Button size="sm" type="submit" value="open" disabled={busy || mustConfirm || !valid}>
          Open in X <ArrowUpRight size={15} aria-hidden="true" />
        </Button>
        {editing && (
          <Button
            size="sm"
            type="submit"
            value="edit"
            variant="outline"
            disabled={busy || !valid || text === body}
          >
            Save edit
          </Button>
        )}
        {!editing && (
          <PostedPanel
            draft={draft}
            text={draft.openedText ?? body}
            disabled={busy || mustConfirm}
            action={(form) => send('posted', form)}
          />
        )}
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => {
            setEdited(editing ? undefined : body);
            if (!editing)
              requestAnimationFrame(() => document.getElementById(`draft-${draft.id}`)?.focus());
          }}
        >
          {editing ? 'Cancel edit' : 'Edit'}
        </Button>
        {!editing && (
          <>
            <CopyButton
              text={text}
              onFail={() => {
                // Without the clipboard the text is opened, where it can be selected.
                setEdited(body);
              }}
            />
            <RejectPanel draft={draft} disabled={busy} send={send} />
          </>
        )}
      </div>
    </form>
  );
}

function ReplyText({
  id,
  body,
  edited,
  valid,
  onChange,
}: {
  id: string;
  body: string;
  edited?: string;
  valid: boolean;
  onChange: (text: string) => void;
}) {
  return (
    <>
      {edited === undefined ? (
        <p className="conversation-text">{body}</p>
      ) : (
        <Textarea
          id={id}
          aria-label="Edit the reply"
          value={edited}
          rows={5}
          required
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      )}
      {!valid && (edited ?? body).trim() && (
        <p role="status">A reply can have up to 25,000 characters.</p>
      )}
    </>
  );
}

/** Two replies to one post look automatic, so a second one needs a clear yes. */
function RepliedBefore({
  posted,
  confirmed,
  onConfirm,
}: {
  posted: number;
  confirmed: boolean;
  onConfirm: (posted: number) => void;
}) {
  if (!posted) return null;
  return (
    <label className="reply-blocked">
      <input
        type="checkbox"
        checked={confirmed}
        onChange={(event) => {
          onConfirm(event.target.checked ? posted : 0);
        }}
      />
      You already replied to this post. Post another reply anyway.
    </label>
  );
}

function CopyButton({ text, onFail }: { text: string; onFail: () => void }) {
  const { toast } = useToast();
  return (
    <Button
      size="sm"
      type="button"
      variant="ghost"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          toast('Copied');
        } catch {
          onFail();
        }
      }}
    >
      <Copy size={14} aria-hidden="true" /> Copy
    </Button>
  );
}

type Save = (form: FormData) => ReturnType<typeof submitXReplyReview>;

function PostedPanel({
  draft,
  text,
  disabled,
  action,
}: {
  draft: Draft;
  text: string;
  disabled: boolean;
  action: Save;
}) {
  const id = `posted-${draft.id}`;
  return (
    <EditPanel
      title="I posted it"
      description="The agent learns from what you really posted."
      action={action}
      trigger={
        <Button size="sm" type="button" variant="outline" disabled={disabled}>
          I posted it
        </Button>
      }
    >
      <Field>
        <FieldLabel htmlFor={`${id}-text`}>What you posted</FieldLabel>
        <Textarea
          id={`${id}-text`}
          name="text"
          rows={5}
          maxLength={25000}
          defaultValue={text}
          required
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-link`}>Link to your reply (optional)</FieldLabel>
        <Input
          id={`${id}-link`}
          name="url"
          type="url"
          maxLength={400}
          placeholder="https://x.com/…/status/…"
        />
      </Field>
    </EditPanel>
  );
}

function RejectPanel({
  draft,
  disabled,
  send,
}: {
  draft: Draft;
  disabled: boolean;
  send: (operation: Operation, form: FormData) => ReturnType<typeof submitXReplyReview>;
}) {
  const id = `reject-${draft.id}`;
  const [reason, setReason] = useState('');
  return (
    <EditPanel
      title="Reject this reply"
      saveLabel="Reject"
      action={(form) => {
        const chosen = form.get('category');
        if (chosen === 'other') form.set('category', '');
        return send(chosen === 'nothing' ? 'dismissed' : 'rejected', form);
      }}
      onOpenChange={() => {
        setReason('');
      }}
      trigger={
        <Button size="sm" type="button" variant="ghost" disabled={disabled}>
          Reject
        </Button>
      }
    >
      <Field>
        <FieldLabel htmlFor={`${id}-reason`}>What was wrong?</FieldLabel>
        <Select name="category" value={reason} onValueChange={setReason} required>
          <SelectTrigger id={`${id}-reason`}>
            <SelectValue placeholder="Choose a reason" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="conversation">Wrong conversation</SelectItem>
            <SelectItem value="wording">Poor wording</SelectItem>
            <SelectItem value="other">Something else</SelectItem>
            <SelectItem value="nothing">Nothing, just remove it</SelectItem>
          </SelectContent>
        </Select>
        {reason === 'nothing' && (
          <FieldDescription>The agent does not learn from it.</FieldDescription>
        )}
      </Field>
      {reason !== 'nothing' && (
        <Field>
          <FieldLabel htmlFor={`${id}-note`}>Note for the agent (optional)</FieldLabel>
          <Textarea id={`${id}-note`} name="note" rows={3} maxLength={2000} />
        </Field>
      )}
    </EditPanel>
  );
}
