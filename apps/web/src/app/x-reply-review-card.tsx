'use client';

import { type FormEvent, useState, useTransition } from 'react';

import { useRouter } from 'next/navigation';

import { ArrowUpRight, Check, ChevronDown, Copy } from 'lucide-react';

import { submitXReplyReview } from '@/actions/manual-x-reply-review';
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
import { agentLinks } from '@/lib/agent-links';
import { manualReplyDraft } from '@/lib/runtime/x/manual-reply-input';
import type { getXReplyReviews } from '@/lib/server/manual-x-reply-reviews';

type Draft = Awaited<ReturnType<typeof getXReplyReviews>>['groups'][number]['drafts'][number];
const stateLabels = { posted: 'Reviewer-confirmed', rejected: 'Rejected', dismissed: 'Dismissed' };

export function XReplyReviewCard({
  agentId,
  draft,
  number,
  initiallyOpen,
}: {
  agentId: string;
  draft: Draft;
  number: number;
  initiallyOpen: boolean;
}) {
  const pendingLabel = draft.openedAt ? 'Opened on X · Pending' : 'Pending';
  const source = draft.runId
    ? agentLinks.run(agentId, draft.runId)
    : draft.sessionId && agentLinks.activity(agentId);
  const label = draft.outcome ? stateLabels[draft.outcome.status] : pendingLabel;
  return (
    <article className="x-review-draft" id={'x-reply-' + draft.id}>
      <details className="x-review-draft-disclosure" open={initiallyOpen}>
        <summary>
          <span className="x-review-draft-title">Draft {number}</span>
          <span className="x-review-state" data-opened={!!draft.openedAt && !draft.outcome}>
            {label}
          </span>
          <ChevronDown className="x-review-chevron" size={16} aria-hidden="true" />
          <span className="x-review-draft-preview">{draft.edited ?? draft.original}</span>
        </summary>
        <div className="x-review-draft-body">
          {draft.rationale && (
            <div className="x-review-rationale">
              <h4>Why engage</h4>
              <p className="preserve-text">{draft.rationale}</p>
            </div>
          )}
          {draft.outcome ? (
            <ReviewOutcome original={draft.original} edit={draft.edited} outcome={draft.outcome} />
          ) : (
            <PendingReplyReview agentId={agentId} draft={draft} />
          )}
          {draft.outcome ? (
            source && (
              <a className="x-review-original" href={source}>
                See how it got here
              </a>
            )
          ) : (
            <details className="x-review-original">
              <summary>Original draft</summary>
              <p className="preserve-text">{draft.original}</p>
              {source && <a href={source}>See how it got here</a>}
            </details>
          )}
        </div>
      </details>
    </article>
  );
}

function ReviewOutcome({
  original,
  edit,
  outcome,
}: {
  original: string;
  edit: string | null;
  outcome: NonNullable<Draft['outcome']>;
}) {
  return (
    <div className="x-review-outcome">
      <div>
        <h4>Agent draft</h4>
        <p className="preserve-text">{original}</p>
      </div>
      {edit && (
        <div>
          <h4>Orbit edit</h4>
          <p className="preserve-text">{edit}</p>
        </div>
      )}
      {outcome.finalText && (
        <div>
          <h4>Final wording</h4>
          <p className="preserve-text">{outcome.finalText}</p>
          <p className="muted">
            {outcome.finalText.trim() === original.trim()
              ? 'Posted as drafted'
              : 'Edited and posted'}
          </p>
        </div>
      )}
      {outcome.publishedPostId && (
        <ExternalLink href={'https://x.com/i/web/status/' + outcome.publishedPostId}>
          View published reply on X
        </ExternalLink>
      )}
      {outcome.status === 'posted' && (
        <p className="muted">Confirmed by a reviewer · Not verified by X</p>
      )}
      {outcome.status === 'dismissed' && (
        <p className="muted">Removed from the queue without feedback for the agent.</p>
      )}
      {outcome.category && (
        <p>{outcome.category === 'conversation' ? 'Wrong conversation' : 'Poor wording'}</p>
      )}
      {outcome.note && <p className="preserve-text">{outcome.note}</p>}
    </div>
  );
}

type ReviewForm = (event: FormEvent<HTMLFormElement>) => void;

function PendingReplyReview({ agentId, draft }: { agentId: string; draft: Draft }) {
  const router = useRouter();
  const { toast } = useToast();
  const [busy, startTransition] = useTransition();
  const [acknowledged, setAcknowledged] = useState(0);
  const [error, setError] = useState<string>();
  const [composerLink, setComposerLink] = useState<string>();
  const body = draft.edited ?? draft.original;
  const needsAcknowledgement = draft.siblingsPosted > acknowledged;
  const prefix = 'draft-' + draft.id;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
    data.set('agentId', agentId);
    data.set('reviewId', draft.id);
    data.set('revision', String(draft.revision));
    data.set('acknowledged', String(acknowledged));
    setError(undefined);
    setComposerLink(undefined);
    const composer = data.get('operation') === 'open' ? window.open('', '_blank') : null;
    if (composer) composer.opener = null;
    startTransition(async () => {
      try {
        const result = await submitXReplyReview(data);
        if (result.error) {
          composer?.close();
          setError(result.error);
          router.refresh();
          return;
        }
        if (result.href) {
          if (composer && !composer.closed) composer.location.replace(result.href);
          else setComposerLink(result.href);
          router.refresh();
          return;
        }
        if (result.message) toast(result.message, { variant: 'success' });
      } catch {
        composer?.close();
        setError('Could not confirm the update. Reload the queue to check its state.');
      }
    });
  }

  return (
    <>
      {draft.siblingsPosted > 0 && (
        <div className="x-review-notice">
          <p>
            <strong>Reply already posted</strong>
          </p>
          <label htmlFor={prefix + '-continue'} className="flex items-start gap-2">
            <input
              type="checkbox"
              id={prefix + '-continue'}
              checked={!needsAcknowledgement}
              onChange={(e) => setAcknowledged(e.target.checked ? draft.siblingsPosted : 0)}
            />
            I intend to post another reply to this post.
          </label>
        </div>
      )}
      <DraftEditor
        key={draft.revision}
        id={prefix + '-edit'}
        initial={body}
        hasEdit={draft.edited !== null}
        submit={submit}
        busy={busy}
        canOpen={!needsAcknowledgement}
      />
      <RecordReplyForm
        opened={!!draft.openedAt}
        id={prefix}
        initial={draft.openedText ?? body}
        submit={submit}
        disabled={busy || needsAcknowledgement}
      />
      <div className="x-review-decisions">
        <RejectReplyForm id={prefix} submit={submit} busy={busy} />
        <form onSubmit={submit} className="x-review-dismiss">
          <Button
            name="operation"
            value="dismissed"
            type="submit"
            disabled={busy}
            variant="ghost"
            aria-describedby={prefix + '-dismiss-help'}
          >
            Dismiss draft
          </Button>
          <span id={prefix + '-dismiss-help'}>No feedback for the agent</span>
        </form>
      </div>
      {composerLink && (
        <ExternalLink href={composerLink}>Continue to saved reply on X</ExternalLink>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </>
  );
}

function DraftEditor({
  id,
  initial,
  hasEdit,
  submit,
  busy,
  canOpen,
}: {
  id: string;
  initial: string;
  hasEdit: boolean;
  submit: ReviewForm;
  busy: boolean;
  canOpen: boolean;
}) {
  const { toast } = useToast();
  const [text, setText] = useState(initial);
  const changed = text !== initial;
  const valid = manualReplyDraft.safeParse(text).success;
  return (
    <form onSubmit={submit} className="x-review-editor" aria-busy={busy}>
      <Field>
        <FieldLabel htmlFor={id}>Reply to open on X</FieldLabel>
        <Textarea
          id={id}
          name="text"
          required
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={4}
          aria-describedby={id + '-help'}
        />
        <div className="x-review-editor-meta">
          <span id={id + '-help'}>
            {changed
              ? 'Unsaved changes'
              : hasEdit
                ? 'Edit saved in Orbit'
                : 'Agent’s draft · Ready to review'}
          </span>
          <span>{text.trim().length} characters</span>
        </div>
      </Field>
      {!valid && text.trim() && (
        <p role="status">Orbit supports manual drafts up to 25,000 characters.</p>
      )}
      <div className="x-review-editor-actions">
        <Button name="operation" value="open" type="submit" disabled={busy || !canOpen || !valid}>
          Open in X <ArrowUpRight size={15} aria-hidden="true" />
        </Button>
        <Button
          name="operation"
          value="edit"
          type="submit"
          disabled={busy || !changed || !valid}
          variant="outline"
        >
          Save edit
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={async (event) => {
            const text = event.currentTarget.form?.elements.namedItem('text');
            if (!(text instanceof HTMLTextAreaElement)) return;
            try {
              await navigator.clipboard.writeText(text.value);
              toast('Reply copied.', { variant: 'success' });
            } catch {
              text.select();
            }
          }}
        >
          <Copy size={14} aria-hidden="true" /> Copy reply
        </Button>
      </div>
      <p className="x-review-help">Open in X saves your edit. You make the final send on X.</p>
    </form>
  );
}

function RecordReplyForm({
  opened,
  id,
  initial,
  submit,
  disabled,
}: {
  id: string;
  initial: string;
  submit: ReviewForm;
  disabled: boolean;
  opened: boolean;
}) {
  return (
    <details className="x-review-confirm" data-opened={opened}>
      <summary>
        <Check size={16} aria-hidden="true" />
        <span>Confirm posted</span>
        <ChevronDown size={16} aria-hidden="true" />
      </summary>
      <p className="x-review-help">
        Only confirm after sending on X. Closing the composer leaves this draft pending.
      </p>
      <form onSubmit={submit} className="x-review-form">
        <Field>
          <FieldLabel htmlFor={id + '-final'}>Final wording on X</FieldLabel>
          <Textarea
            id={id + '-final'}
            key={initial}
            name="text"
            required
            rows={3}
            maxLength={25000}
            defaultValue={initial}
            aria-describedby={id + '-final-help'}
          />
          <FieldDescription id={id + '-final-help'}>
            Made changes on X? Paste the exact wording you published.
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={id + '-link'}>Published reply URL (optional)</FieldLabel>
          <Input
            id={id + '-link'}
            name="url"
            type="url"
            maxLength={400}
            placeholder="https://x.com/…/status/…"
          />
        </Field>
        <Button name="operation" value="posted" type="submit" disabled={disabled}>
          Record posted reply
        </Button>
      </form>
    </details>
  );
}

function RejectReplyForm({ id, submit, busy }: { id: string; submit: ReviewForm; busy: boolean }) {
  return (
    <details className="x-review-reject">
      <summary>
        Reject draft <ChevronDown size={14} aria-hidden="true" />
      </summary>
      <form onSubmit={submit} className="x-review-form">
        <p className="x-review-help">
          Help the agent choose better conversations or improve its wording.
        </p>
        <Field>
          <FieldLabel htmlFor={id + '-category'}>Reason (optional)</FieldLabel>
          <Select name="category">
            <SelectTrigger id={id + '-category'}>
              <SelectValue placeholder="Choose a reason" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="conversation">Wrong conversation</SelectItem>
              <SelectItem value="wording">Poor wording</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor={id + '-note'}>Review note (optional)</FieldLabel>
          <Textarea id={id + '-note'} name="note" rows={2} maxLength={2000} />
        </Field>
        <Button
          name="operation"
          value="rejected"
          type="submit"
          disabled={busy}
          variant="destructive"
        >
          Reject draft
        </Button>
      </form>
    </details>
  );
}
