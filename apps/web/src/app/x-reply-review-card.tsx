'use client';

import { type FormEvent, useState, useTransition } from 'react';

import { useRouter } from 'next/navigation';

import { submitXReplyReview } from '@/actions/manual-x-reply-review';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import type { getXReplyReviews } from '@/lib/server/manual-x-reply-reviews';

type Draft = Awaited<ReturnType<typeof getXReplyReviews>>['groups'][number]['drafts'][number];
const stateLabels = { posted: 'Reviewer-confirmed', rejected: 'Rejected', dismissed: 'Dismissed' };

export function XReplyReviewCard({ agentId, draft }: { agentId: string; draft: Draft }) {
  const pendingLabel = draft.openedAt ? 'Opened on X · Pending' : 'Pending';
  const label = draft.outcome ? stateLabels[draft.outcome.status] : pendingLabel;
  return (
    <article className="action-proposal space-y-3" id={'x-reply-' + draft.id}>
      <div className="result-section-heading flex-wrap">
        <h4>Agent draft</h4>
        <span className="muted">{label}</span>
      </div>
      <blockquote className="preserve-text">{draft.original}</blockquote>
      {draft.rationale && <p className="muted preserve-text">{draft.rationale}</p>}
      <a href={'/agents/' + agentId + '?run=' + draft.runId}>View originating run</a>
      {draft.outcome ? (
        <ReviewOutcome original={draft.original} edit={draft.edited} outcome={draft.outcome} />
      ) : (
        <PendingReplyReview agentId={agentId} draft={draft} />
      )}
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
    <div className="space-y-2">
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
        <a
          href={'https://x.com/i/web/status/' + outcome.publishedPostId}
          target="_blank"
          rel="noreferrer"
        >
          View published reply on X
        </a>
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
  const [composer, setComposer] = useState<string>();
  const body = draft.edited ?? draft.original;
  const needsAcknowledgement = draft.siblingsPosted > acknowledged;
  const prefix = 'draft-' + draft.id;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
    const tab = data.get('operation') === 'open' ? window.open('about:blank', '_blank') : null;
    if (tab) tab.opener = null;
    data.set('agentId', agentId);
    data.set('reviewId', draft.id);
    data.set('revision', String(draft.revision));
    data.set('acknowledged', String(acknowledged));
    setError(undefined);
    setComposer(undefined);
    startTransition(async () => {
      try {
        const result = await submitXReplyReview(data);
        if (result.error) {
          tab?.close();
          setError(result.error);
          router.refresh();
          return;
        }
        if (result.href) {
          if (tab && !tab.closed) tab.location.replace(result.href);
          else setComposer(result.href);
        }
        if (result.message) toast(result.message, { variant: 'success' });
      } catch {
        tab?.close();
        setError('Could not confirm the update. Reload the queue to check its state.');
      }
    });
  }

  return (
    <>
      {draft.siblingsPosted > 0 && (
        <div className="space-y-2">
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
      {composer && (
        <a href={composer} target="_blank" rel="noreferrer">
          Open X composer in a new tab
        </a>
      )}
      <RecordReplyForm
        id={prefix}
        initial={draft.openedText ?? body}
        submit={submit}
        disabled={busy || needsAcknowledgement}
      />
      <RejectReplyForm id={prefix} submit={submit} busy={busy} />
      <form onSubmit={submit}>
        <Button name="operation" value="dismissed" type="submit" disabled={busy} variant="ghost">
          Dismiss draft
        </Button>
      </form>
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
  return (
    <form onSubmit={submit} className="space-y-2">
      <label htmlFor={id}>Reply to open on X</label>
      {hasEdit && <span className="muted block">Edit saved in Orbit</span>}
      <Textarea id={id} name="text" required maxLength={280} defaultValue={initial} rows={3} />
      <div className="flex flex-wrap gap-2">
        <Button name="operation" value="edit" type="submit" disabled={busy} variant="outline">
          Save edit
        </Button>
        <Button name="operation" value="open" type="submit" disabled={busy || !canOpen}>
          Open in X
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
          Copy reply
        </Button>
      </div>
    </form>
  );
}

function RecordReplyForm({
  id,
  initial,
  submit,
  disabled,
}: {
  id: string;
  initial: string;
  submit: ReviewForm;
  disabled: boolean;
}) {
  return (
    <details className="evaluation-detail">
      <summary>Confirm posted</summary>
      <form onSubmit={submit} className="space-y-2">
        <label htmlFor={id + '-final'}>Final wording on X</label>
        <Textarea
          id={id + '-final'}
          key={initial}
          name="text"
          required
          rows={3}
          maxLength={25000}
          defaultValue={initial}
        />
        <label htmlFor={id + '-link'}>Published reply URL (optional)</label>
        <Input id={id + '-link'} name="url" type="url" maxLength={400} />
        <Button name="operation" value="posted" type="submit" disabled={disabled}>
          Record posted reply
        </Button>
      </form>
    </details>
  );
}

function RejectReplyForm({ id, submit, busy }: { id: string; submit: ReviewForm; busy: boolean }) {
  return (
    <details className="evaluation-detail">
      <summary>Reject draft</summary>
      <form onSubmit={submit} className="space-y-2">
        <label htmlFor={id + '-category'}>Reason (optional)</label>
        <select
          id={id + '-category'}
          name="category"
          aria-label="Reason (optional)"
          className="workspace-input"
        >
          <option value="">Choose a reason</option>
          <option value="conversation">Wrong conversation</option>
          <option value="wording">Poor wording</option>
        </select>
        <label htmlFor={id + '-note'}>Review note (optional)</label>
        <Textarea id={id + '-note'} name="note" rows={2} maxLength={2000} />
        <Button name="operation" value="rejected" type="submit" disabled={busy} variant="outline">
          Reject draft
        </Button>
      </form>
    </details>
  );
}
