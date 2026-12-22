'use client';

import { type ReactNode, useId, useRef, useState, useTransition } from 'react';

import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { Ellipsis } from 'lucide-react';

import { reviewProposal } from '@/actions/policy';
import { ApprovalDraftField } from '@/app/approval-draft-field';
import { DecisionContent } from '@/app/decision-content';
import { Moment } from '@/app/moment';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useToast } from '@/components/ui/toast';
import { agentLinks } from '@/lib/agent-links';
import {
  approvalBlockReason,
  clarifyApprovalError,
  sendingOff,
} from '@/lib/approvals/block-reason';
import { describeRequest, hasMessage } from '@/lib/approvals/request-text';
import { INTRODUCTION_REVIEW } from '@/lib/runtime/introductions/types';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import { parsePublication, X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import type { ApprovalItem } from '@/lib/server/approval-queries';

const unsaved = 'Your decision could not be saved. Check your connection and try again.';

/** What the administrator can only accept or turn down as it is. */
const asWritten = new Set([
  'x.follow',
  'x.unfollow',
  INTRODUCTION_REVIEW,
  EMAIL_INTRODUCTION_ACTION,
]);

function useDecision(item: ApprovalItem) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState('');
  const [pending, startTransition] = useTransition();
  function decide(decision: 'approved' | 'rejected', draft: string | undefined, done: () => void) {
    const form = new FormData();
    form.set('agentId', item.agentId);
    form.set('intentId', item.id);
    form.set('decision', decision);
    if (draft !== undefined) form.set('draft', draft);
    startTransition(async () => {
      setError('');
      try {
        const result = await reviewProposal(form);
        if ('error' in result) {
          setError(clarifyApprovalError(result.error));
          return;
        }
        toast(result.message);
        done();
        // The buttons stay off until the page no longer shows the request.
        startTransition(() => {
          router.refresh();
        });
      } catch {
        setError(unsaved);
      }
    });
  }
  return { decide, error, pending };
}

function CardMenu({ item }: { item: ApprovalItem }) {
  const origin = agentLinks.origin(item.agentId, item);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="More about this request">
          <Ellipsis size={18} aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="library-menu">
        {origin && (
          <DropdownMenuItem asChild>
            <Link href={origin}>See how it got here</Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem asChild>
          <Link href={agentLinks.abilities(item.agentId, 'approvals')}>
            Choose what {item.agentName} asks about
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CardHeader({
  item,
  headingId,
  select,
}: {
  item: ApprovalItem;
  headingId: string;
  select?: ReactNode;
}) {
  return (
    <header>
      {select}
      <h3 id={headingId}>
        <Link href={agentLinks.today(item.agentId)}>{item.agentName}</Link> wants to{' '}
        {describeRequest(item)}
      </h3>
      <CardMenu item={item} />
      <p className="decision-when">
        <Moment at={new Date(item.createdAt).toISOString()} as="distance" />
        {item.reviewExpiresAt && (
          <>
            {' · expires '}
            <Moment at={new Date(item.reviewExpiresAt).toISOString()} as="distance" />
          </>
        )}
      </p>
    </header>
  );
}

const canEdit = (item: ApprovalItem) =>
  !item.tregWriteReview &&
  !asWritten.has(item.actionType) &&
  hasMessage(item.actionType, item.draft);

/** Why the request cannot be approved now. */
function whyBlocked(item: ApprovalItem, globalPaused: boolean) {
  return (
    item.blockedReason ??
    approvalBlockReason({
      lifecycle: item.agentLifecycle,
      globalPaused,
      actionType: item.actionType,
    })
  );
}

/** What stands in the way of approving, or went wrong while deciding. */
function Obstacles({
  unpublishable,
  blocked,
  error,
}: {
  unpublishable: boolean;
  blocked: string | null;
  error: string;
}) {
  return (
    <>
      {unpublishable && (
        <p className="decision-blocked">It cannot be posted as it is. Edit it first.</p>
      )}
      {blocked && <p className="decision-blocked">{blocked}</p>}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </>
  );
}

/** Reads what would go out, lets the administrator edit it, and sends the decision. */
function Decide({
  item,
  globalPaused,
  onEditing,
}: {
  item: ApprovalItem;
  globalPaused: boolean;
  onEditing?: (editing: boolean) => void;
}) {
  const draftId = useId();
  const footer = useRef<HTMLElement>(null);
  const [edited, setEdited] = useState<string>();
  const { decide, error, pending } = useDecision(item);
  const editing = edited !== undefined;
  const blocked = whyBlocked(item, globalPaused);
  const publishable =
    item.actionType !== X_POST_ACTION ||
    Boolean(parsePublication(edited ?? item.draft ?? '', !editing || item.richDraft));

  function edit(next: string | undefined) {
    setEdited(next);
    onEditing?.(next !== undefined);
  }
  function review(decision: 'approved' | 'rejected') {
    decide(decision, decision === 'approved' ? edited : undefined, () => {
      footer.current?.closest<HTMLElement>('[data-decisions]')?.focus({ preventScroll: true });
    });
  }

  return (
    <>
      <DecisionContent item={item} showDraft={!editing} />
      {editing && (
        <ApprovalDraftField
          id={draftId}
          actionType={item.actionType}
          richDraft={item.richDraft}
          draft={edited}
          readOnly={pending}
          onChange={edit}
        />
      )}
      <Obstacles
        unpublishable={!publishable && !editing}
        blocked={blocked === sendingOff ? null : blocked}
        error={error}
      />
      <footer ref={footer}>
        <Button
          type="button"
          size="sm"
          disabled={pending || Boolean(blocked) || !publishable}
          title={blocked ?? undefined}
          onClick={() => {
            review('approved');
          }}
        >
          {pending ? 'Working…' : editing ? 'Approve with edits' : 'Approve'}
        </Button>
        {canEdit(item) && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => {
              edit(editing ? undefined : (item.draft ?? ''));
              if (!editing) requestAnimationFrame(() => document.getElementById(draftId)?.focus());
            }}
          >
            {editing ? 'Cancel edit' : 'Edit'}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="decision-reject"
          disabled={pending}
          onClick={() => {
            review('rejected');
          }}
        >
          Reject
        </Button>
      </footer>
    </>
  );
}

/**
 * One request, decided where it is read. The text it would send reads as text until the
 * administrator chooses to edit it. Put the cards in an element with `data-decisions` and a
 * tabindex, which takes the focus when a decided card leaves.
 */
export function DecisionCard({
  item,
  globalPaused,
  select,
  onEditing,
}: {
  item: ApprovalItem;
  /** Sending is off for every agent. The page says so once, so the card does not repeat it. */
  globalPaused: boolean;
  /** The box that selects the card, while several are decided together. */
  select?: ReactNode;
  onEditing?: (editing: boolean) => void;
}) {
  const heading = useId();
  return (
    <article id={`request-${item.id}`} className="decision-card" aria-labelledby={heading}>
      <CardHeader item={item} headingId={heading} select={select} />
      {item.actionType === 'x_dm.reply' ? (
        <footer>
          <Button asChild size="sm">
            <Link href={agentLinks.dms(item.agentId, { thread: item.dmThreadId, intent: item.id })}>
              Open the conversation
            </Link>
          </Button>
        </footer>
      ) : (
        <Decide item={item} globalPaused={globalPaused} onEditing={onEditing} />
      )}
    </article>
  );
}
