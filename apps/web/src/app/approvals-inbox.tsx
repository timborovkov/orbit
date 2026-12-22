'use client';

import { useId, useMemo, useRef, useState, useTransition } from 'react';

import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { Inbox, Pencil } from 'lucide-react';

import { reviewProposal, reviewProposalsBulk } from '@/actions/policy';
import { ApprovalDraftField } from '@/app/approval-draft-field';
import { type ApprovalPost, ApprovalSourcePost } from '@/app/approval-source-post';
import { FollowingProposal } from '@/app/following-proposal';
import { PublicationPreview } from '@/app/publication-preview';
import { SendingOffNotice } from '@/app/sending-off-notice';
import { TregWritePreview } from '@/app/treg-write-preview';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceSelect } from '@/components/ui/choice-select';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import {
  approvalBlockReason,
  clarifyApprovalError,
  sendingOff,
} from '@/lib/approvals/block-reason';
import { hasMessage, requestText } from '@/lib/approvals/request-text';
import { approvalReviewLimit } from '@/lib/approvals/rules';
import { formatAge, formatUtcTimestamp } from '@/lib/format';
import { INTRODUCTION_REVIEW } from '@/lib/runtime/introductions/types';
import { EMAIL_INTRODUCTION_ACTION } from '@/lib/runtime/outbound/types';
import { dmReviewHref } from '@/lib/runtime/x/dm/input';
import { parsePublication, X_POST_ACTION } from '@/lib/runtime/x/publication-input';
import { logEntryQuery } from '@/lib/session-display';
import type { TregWriteReview } from '@/lib/treg';
import { cn } from '@/lib/utils';

export interface ApprovalItem {
  richDraft?: boolean;
  id: string;
  tregWriteReview?: TregWriteReview | null;
  dmThreadId?: string | null;
  agentId: string;
  agentName: string;
  agentLifecycle?: string;
  actionType: string;
  runId: string | null;
  /** Where the agent's log shows it asking for this. */
  logEntry?: number | null;
  introductionId: string | null;
  introduces: string[] | null;
  recipients: string[];
  sourcePost: ApprovalPost | null;
  draft: string | null;
  subject?: string | null;
  followingAccount?: string | null;
  followingEvidence?: string | null;
  reason: string | null;
  blockedReason?: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired' | null;
  createdAt: Date | string;
  reviewedBy: string | null;
  reviewedAt: Date | string | null;
  reviewNote: string | null;
}

const requestFor = (item: ApprovalItem) =>
  requestText({
    actionType: item.actionType,
    recipients: item.recipients,
    author: item.sourcePost?.author,
    authorId: item.sourcePost?.authorId,
    introduces: item.introduces,
  });

function statusBadge(status: ApprovalItem['status']) {
  if (status === 'approved') {
    return (
      <Badge className="border-transparent bg-emerald-600/15 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-300">
        Approved
      </Badge>
    );
  }
  if (status === 'rejected') {
    return <Badge variant="destructive">Rejected</Badge>;
  }
  if (status === 'expired') {
    return <Badge variant="secondary">Expired</Badge>;
  }
  return <Badge variant="outline">Waiting</Badge>;
}

function AgeWithTooltip({ value, renderedAt }: { value: Date | string; renderedAt: string }) {
  const label = `${formatAge(value, new Date(renderedAt))} ago`;
  const full = formatUtcTimestamp(value);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time className="muted approvals-age" dateTime={new Date(value).toISOString()} title={full}>
          {label}
        </time>
      </TooltipTrigger>
      <TooltipContent>{full}</TooltipContent>
    </Tooltip>
  );
}

function ProposalContext({ item }: { item: ApprovalItem }) {
  const source = item.runId
    ? `?run=${item.runId}#run-${item.runId}`
    : item.logEntry && logEntryQuery(item.logEntry);
  if (!source && !item.introductionId) return null;
  return (
    <div className="approvals-proposal-context">
      {item.introductionId && (
        <Link href={`/people/introductions/${item.introductionId}`}>
          What each person agreed to
        </Link>
      )}
      {item.actionType === EMAIL_INTRODUCTION_ACTION && (
        <>
          <span className="wrap-break-word">To {item.recipients.join(', ')}</span>
          <span className="wrap-break-word">Subject {item.subject}</span>
        </>
      )}
      {source && <Link href={`/agents/${item.agentId}${source}`}>See how it got here</Link>}
    </div>
  );
}

function PendingDraftBlock({
  item,
  draftId,
  editing,
  draft,
  pendingUi,
  approveBlockedReason,
  onCancel,
  onChangeDraft,
  onSaveApprove,
  onStartEdit,
}: {
  item: ApprovalItem;
  draftId: string;
  editing: boolean;
  draft: string;
  pendingUi: boolean;
  approveBlockedReason: string | null;
  onCancel: () => void;
  onChangeDraft: (value: string) => void;
  onSaveApprove: () => void;
  onStartEdit: () => void;
}) {
  if (item.tregWriteReview) return <TregWritePreview review={item.tregWriteReview} />;
  if (editing) {
    const isPost = item.actionType === X_POST_ACTION;
    return (
      <div className="approvals-draft-block">
        <ApprovalDraftField
          id={draftId}
          actionType={item.actionType}
          richDraft={item.richDraft}
          draft={draft}
          readOnly={pendingUi}
          onChange={onChangeDraft}
        />
        <div className="approvals-draft-toolbar">
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={
              pendingUi ||
              Boolean(approveBlockedReason) ||
              (isPost && !parsePublication(draft, item.richDraft === true))
            }
            title={approveBlockedReason ?? undefined}
            onClick={onSaveApprove}
          >
            {pendingUi ? 'Working…' : 'Save & approve'}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="approvals-draft-block">
      {item.richDraft && item.draft ? (
        <PublicationPreview draft={item.draft} />
      ) : (
        <blockquote className="approvals-preview">
          {(item.draft ?? '').trim() || 'Nothing written yet.'}
        </blockquote>
      )}
      {item.actionType !== INTRODUCTION_REVIEW && item.actionType !== EMAIL_INTRODUCTION_ACTION && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="approvals-edit-button"
          onClick={onStartEdit}
        >
          <Pencil aria-hidden="true" />
          Edit
        </Button>
      )}
    </div>
  );
}

function PendingCard({
  item,
  selected,
  disableSelection,
  renderedAt,
  pendingUi,
  approveBlockedReason,
  blockedForAll,
  onToggle,
  onEditingChange,
  onReview,
}: {
  item: ApprovalItem;
  selected: boolean;
  disableSelection: boolean;
  renderedAt: string;
  pendingUi: boolean;
  approveBlockedReason: string | null;
  /** The page already says above the list why nothing can be approved. */
  blockedForAll: boolean;
  onToggle: (checked: boolean) => void;
  onEditingChange: (editing: boolean) => void;
  onReview: (decision: 'approved' | 'rejected', draft?: string) => void;
}) {
  const draftId = useId();
  const selectId = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.draft ?? '');
  const request = requestFor(item);
  const setEditingState = (next: boolean) => {
    setEditing(next);
    onEditingChange(next);
  };

  return (
    <li className="approvals-card">
      <div className="approvals-card-select">
        <Checkbox
          id={selectId}
          checked={selected}
          disabled={disableSelection}
          onCheckedChange={(value) => {
            onToggle(value === true);
          }}
          aria-label={`Select: ${item.agentName} wants to ${request}`}
        />
      </div>
      <div className="approvals-card-body">
        <div className="approvals-card-top">
          <div className="approvals-row-meta">
            <h3 className="approvals-request">
              <Link href={`/agents/${item.agentId}`}>{item.agentName}</Link> wants to {request}
            </h3>
            <AgeWithTooltip value={item.createdAt} renderedAt={renderedAt} />
          </div>
          <div className="approvals-card-actions">
            {!editing && (
              <Button
                type="button"
                size="sm"
                disabled={pendingUi || Boolean(approveBlockedReason)}
                title={approveBlockedReason ?? undefined}
                onClick={() => {
                  onReview('approved');
                }}
              >
                {pendingUi ? 'Working…' : 'Approve'}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="text-destructive hover:bg-destructive/10"
              disabled={pendingUi}
              onClick={() => {
                onReview('rejected');
              }}
            >
              {pendingUi ? 'Working…' : 'Reject'}
            </Button>
          </div>
        </div>
        {item.reason && <p className="approvals-reason">{item.reason}</p>}
        <FollowingProposal
          account={item.followingAccount}
          evidence={item.followingEvidence}
          recipients={item.recipients}
        />
        <ApprovalSourcePost post={item.sourcePost} />
        {hasMessage(item.actionType, item.draft) && (
          <PendingDraftBlock
            item={item}
            draftId={draftId}
            editing={editing}
            draft={draft}
            pendingUi={pendingUi}
            approveBlockedReason={approveBlockedReason}
            onCancel={() => {
              setEditingState(false);
              setDraft(item.draft ?? '');
            }}
            onChangeDraft={setDraft}
            onSaveApprove={() => {
              onReview('approved', draft);
            }}
            onStartEdit={() => {
              setEditingState(true);
            }}
          />
        )}
        {approveBlockedReason && !blockedForAll && (
          <p role="status" className="approvals-blocked">
            {approveBlockedReason}
          </p>
        )}
        <ProposalContext item={item} />
      </div>
    </li>
  );
}

function HistoryCard({ item, renderedAt }: { item: ApprovalItem; renderedAt: string }) {
  return (
    <li className="approvals-card approvals-history-card">
      <div className="approvals-card-body">
        <div className="approvals-history-primary">
          <h3 className="approvals-request">
            <Link href={`/agents/${item.agentId}`}>{item.agentName}</Link> wanted to{' '}
            {requestFor(item)}
          </h3>
          {statusBadge(item.reviewNote === 'expired' ? 'expired' : item.status)}
        </div>
        <div className="approvals-history-secondary">
          <AgeWithTooltip value={item.createdAt} renderedAt={renderedAt} />
          {item.reviewedBy ? (
            <span className="approvals-reviewed-by">
              Decided by {item.reviewedBy}
              {item.reviewedAt ? (
                <>
                  {' · '}
                  <AgeWithTooltip value={item.reviewedAt} renderedAt={renderedAt} />
                </>
              ) : null}
            </span>
          ) : null}
        </div>
        <ProposalContext item={item} />
        <FollowingProposal
          account={item.followingAccount}
          evidence={item.followingEvidence}
          recipients={item.recipients}
        />
        <ApprovalSourcePost post={item.sourcePost} />
        {item.draft ? <blockquote className="approvals-preview">{item.draft}</blockquote> : null}
      </div>
    </li>
  );
}

function BulkActionBar({
  selectedCount,
  pendingUi,
  blockedByEdits,
  onApprove,
  onReject,
  onClear,
}: {
  selectedCount: number;
  pendingUi: boolean;
  blockedByEdits: boolean;
  onApprove: () => void;
  onReject: () => void;
  onClear: () => void;
}) {
  const editHint = 'Finish or cancel draft edits before bulk review';
  return (
    <div className="approvals-bulk-bar" role="region" aria-label="Bulk approval actions">
      <span className="approvals-bulk-count">{selectedCount} selected</span>
      <div className="approvals-bulk-actions">
        <Button
          type="button"
          size="sm"
          disabled={pendingUi || blockedByEdits}
          title={blockedByEdits ? editHint : undefined}
          onClick={onApprove}
        >
          Bulk approve
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="text-destructive hover:bg-destructive/10"
          disabled={pendingUi || blockedByEdits}
          title={blockedByEdits ? editHint : undefined}
          onClick={onReject}
        >
          Bulk reject
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={pendingUi} onClick={onClear}>
          Clear
        </Button>
      </div>
    </div>
  );
}

function applyReviewFeedback(
  result: { error?: string; message?: string },
  setMessage: (value: string) => void,
  setMessageTone: (value: 'status' | 'error') => void,
  toast: (message: string, options?: { variant?: 'success' | 'error' }) => number,
  fallbackSuccess: string,
) {
  if (result.error) {
    const msg = clarifyApprovalError(result.error);
    setMessage(msg);
    setMessageTone('error');
    toast(msg, { variant: 'error' });
    return;
  }
  const msg = result.message || fallbackSuccess;
  setMessage(msg);
  setMessageTone(msg.includes('failed') ? 'error' : 'status');
  toast(msg, { variant: msg.includes('failed') ? 'error' : 'success' });
}

function PendingList({
  pending,
  selectAllId,
  selectionLabel,
  allSelected,
  someSelected,
  pendingUi,
  renderedAt,
  visibleSelected,
  blockFor,
  keyFor,
  onSelectAll,
  onToggle,
  onEditingChange,
  onReview,
}: {
  pending: ApprovalItem[];
  selectAllId: string;
  selectionLabel: string;
  allSelected: boolean;
  someSelected: boolean;
  pendingUi: boolean;
  renderedAt: string;
  visibleSelected: Set<string>;
  blockFor: (item: ApprovalItem) => string | null;
  keyFor: (item: ApprovalItem) => string;
  onSelectAll: (checked: boolean) => void;
  onToggle: (key: string, checked: boolean) => void;
  onEditingChange: (key: string, editing: boolean) => void;
  onReview: (item: ApprovalItem, decision: 'approved' | 'rejected', draft?: string) => void;
}) {
  return (
    <section className="surface" aria-labelledby="pending-approvals-title">
      <div className="section-heading approvals-pending-heading">
        <div className="section-label">
          <Checkbox
            id={selectAllId}
            checked={allSelected ? true : someSelected ? 'indeterminate' : false}
            onCheckedChange={(value) => {
              onSelectAll(value === true);
            }}
            disabled={pendingUi}
            aria-label={selectionLabel}
          />
          <h2 id="pending-approvals-title">Waiting for you</h2>
          <span className="count">{pending.length}</span>
        </div>
      </div>
      <ul className="approvals-card-list" aria-label="Pending approvals">
        {pending.map((item) => {
          if (item.actionType === 'x_dm.reply')
            return (
              <li key={item.id} className="approvals-card">
                <Link href={dmReviewHref(item.agentId, item.dmThreadId, item.id)}>
                  {item.agentName} wants to answer a private message on X
                </Link>
              </li>
            );
          const key = keyFor(item);
          return (
            <PendingCard
              key={item.id}
              item={item}
              selected={visibleSelected.has(key)}
              disableSelection={pendingUi || (allSelected && !visibleSelected.has(key))}
              renderedAt={renderedAt}
              pendingUi={pendingUi}
              approveBlockedReason={blockFor(item)}
              blockedForAll={blockFor(item) === sendingOff}
              onToggle={(checked) => {
                onToggle(key, checked);
              }}
              onEditingChange={(editing) => {
                onEditingChange(key, editing);
              }}
              onReview={(decision, draft) => {
                onReview(item, decision, draft);
              }}
            />
          );
        })}
      </ul>
      {someSelected ? <div className="approvals-bulk-spacer" aria-hidden="true" /> : null}
    </section>
  );
}

function ResolvedList({ resolved, renderedAt }: { resolved: ApprovalItem[]; renderedAt: string }) {
  const searchRef = useRef<HTMLInputElement>(null);
  const [outcome, setOutcome] = useState('all');
  const [query, setQuery] = useState('');
  const words = query.trim().toLowerCase().split(/\s+/);
  const matches = resolved.filter((item) => {
    const status = item.reviewNote === 'expired' ? 'expired' : item.status;
    if (outcome !== 'all' && status !== outcome) return false;
    const text = [
      item.agentName,
      requestFor(item),
      item.actionType,
      item.subject,
      item.reviewedBy,
      item.runId,
      ...item.recipients,
    ]
      .join(' ')
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return (
    <section className="surface" aria-labelledby="approval-history-title">
      <div className="section-heading">
        <div className="section-label">
          <h2 id="approval-history-title">Earlier decisions</h2>
          <span className="count" aria-live="polite">
            {matches.length} of {resolved.length}
          </span>
        </div>
      </div>
      <div className="decision-filters" role="group" aria-label="Filter decision history">
        <Input
          type="search"
          ref={searchRef}
          aria-label="Search decisions"
          placeholder="Search by agent, person or action"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <ChoiceSelect
          aria-label="Decision outcome"
          className="w-auto"
          value={outcome}
          onValueChange={setOutcome}
          options={[
            { value: 'all', label: 'All outcomes' },
            { value: 'approved', label: 'Approved' },
            { value: 'rejected', label: 'Rejected' },
            { value: 'expired', label: 'Expired' },
          ]}
        />
        {(query || outcome !== 'all') && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setQuery('');
              setOutcome('all');
              searchRef.current?.focus();
            }}
          >
            Clear filters
          </Button>
        )}
      </div>
      {!matches.length && (
        <p className="field-hint" role="status">
          No decisions match these filters.
        </p>
      )}
      <ul className="approvals-card-list" aria-label="Resolved approvals">
        {matches.map((item) => (
          <HistoryCard key={item.id} item={item} renderedAt={renderedAt} />
        ))}
      </ul>
    </section>
  );
}

export function ApprovalsInbox({
  pending,
  resolved,
  renderedAt,
  globalPaused,
  agentStates,
}: {
  pending: ApprovalItem[];
  resolved: ApprovalItem[];
  renderedAt: string;
  globalPaused: boolean;
  agentStates: Record<string, string>;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [selected, setSelected] = useState(() => new Set<string>());
  const [editingKeys, setEditingKeys] = useState(() => new Set<string>());
  const [message, setMessage] = useState<string | null>(null);
  const [messageTone, setMessageTone] = useState<'status' | 'error'>('status');
  const [pendingUi, startTransition] = useTransition();
  const blockFor = (item: ApprovalItem) =>
    item.blockedReason ??
    approvalBlockReason({
      lifecycle: item.agentLifecycle ?? agentStates[item.agentId] ?? 'shadow',
      globalPaused,
      actionType: item.actionType,
    });
  const selectAllId = useId();

  const keyFor = (item: ApprovalItem) => `${item.agentId}:${item.id}`;
  const pendingKeys = useMemo(
    () => pending.filter((item) => item.actionType !== 'x_dm.reply').map(keyFor),
    [pending],
  );
  const pendingKeySet = useMemo(() => new Set(pendingKeys), [pendingKeys]);
  // Derive against the current filter so stale keys from a previous agent filter are ignored.
  const visibleSelected = useMemo(
    () => new Set([...selected].filter((key) => pendingKeySet.has(key))),
    [selected, pendingKeySet],
  );
  const visibleEditing = useMemo(
    () => new Set([...editingKeys].filter((key) => pendingKeySet.has(key))),
    [editingKeys, pendingKeySet],
  );

  const selectionLimit = Math.min(approvalReviewLimit, pendingKeys.length);
  const allSelected = selectionLimit > 0 && visibleSelected.size === selectionLimit;
  const selectionLabel =
    pendingKeys.length > approvalReviewLimit
      ? `Select up to ${approvalReviewLimit} requests`
      : 'Select all requests';
  const someSelected = pendingKeys.some((key) => visibleSelected.has(key));
  const selectedHasUnsavedEdits = [...visibleSelected].some((key) => visibleEditing.has(key));

  const runBulk = (decision: 'approved' | 'rejected') => {
    if (visibleSelected.size === 0) {
      setMessage('Select at least one request.');
      return;
    }
    if ([...visibleSelected].some((key) => visibleEditing.has(key))) {
      setMessage('Finish or cancel draft edits before bulk approve.');
      return;
    }
    const form = new FormData();
    form.set('decision', decision);
    for (const value of visibleSelected) form.append('selection', value);
    startTransition(async () => {
      try {
        const result = await reviewProposalsBulk(form);
        applyReviewFeedback(result, setMessage, setMessageTone, toast, 'Review saved.');
        setSelected(new Set());
        router.refresh();
      } catch {
        const msg = 'Review could not be saved. Try again.';
        setMessage(msg);
        setMessageTone('error');
        toast(msg, { variant: 'error' });
      }
    });
  };

  const runOne = (item: ApprovalItem, decision: 'approved' | 'rejected', draft?: string) => {
    if (decision === 'approved') {
      const blocked = blockFor(item);
      if (blocked) {
        setMessage(blocked);
        setMessageTone('error');
        toast(blocked, { variant: 'error' });
        return;
      }
    }
    const form = new FormData();
    form.set('agentId', item.agentId);
    form.set('intentId', item.id);
    form.set('decision', decision);
    if (decision === 'approved' && draft !== undefined) form.set('draft', draft);
    startTransition(async () => {
      try {
        const result = await reviewProposal(form);
        applyReviewFeedback(
          result,
          setMessage,
          setMessageTone,
          toast,
          decision === 'approved' ? 'Approved' : 'Rejected',
        );
        router.refresh();
      } catch {
        const msg = 'Review could not be saved. Try again.';
        setMessage(msg);
        setMessageTone('error');
        toast(msg, { variant: 'error' });
      }
    });
  };

  return (
    <TooltipProvider>
      <div className={cn('approvals-inbox', someSelected && 'approvals-inbox-has-bulk')}>
        {message ? (
          <p
            className={messageTone === 'error' ? 'form-error' : 'field-hint'}
            role={messageTone === 'error' ? 'alert' : 'status'}
          >
            {message}
          </p>
        ) : null}

        {globalPaused && pending.length > 0 && <SendingOffNotice />}
        {pending.length > 0 ? (
          <PendingList
            pending={pending}
            selectAllId={selectAllId}
            selectionLabel={selectionLabel}
            allSelected={allSelected}
            someSelected={someSelected}
            pendingUi={pendingUi}
            renderedAt={renderedAt}
            visibleSelected={visibleSelected}
            blockFor={blockFor}
            keyFor={keyFor}
            onSelectAll={(checked) => {
              setSelected(checked ? new Set(pendingKeys.slice(0, selectionLimit)) : new Set());
            }}
            onToggle={(key, checked) => {
              setSelected((current) => {
                const next = new Set([...current].filter((value) => pendingKeySet.has(value)));
                if (!checked) next.delete(key);
                else if (next.size < selectionLimit) next.add(key);
                return next;
              });
            }}
            onEditingChange={(key, editing) => {
              setEditingKeys((current) => {
                const next = new Set(current);
                if (editing) next.add(key);
                else next.delete(key);
                return next;
              });
            }}
            onReview={runOne}
          />
        ) : (
          <Empty className="border border-border py-10 md:py-12" data-testid="approvals-empty">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Inbox aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>Nothing is waiting for you</EmptyTitle>
              <EmptyDescription>
                When an agent needs your yes before it acts, the request appears here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}

        {resolved.length > 0 ? <ResolvedList resolved={resolved} renderedAt={renderedAt} /> : null}

        {someSelected ? (
          <BulkActionBar
            selectedCount={visibleSelected.size}
            pendingUi={pendingUi}
            blockedByEdits={selectedHasUnsavedEdits}
            onApprove={() => {
              runBulk('approved');
            }}
            onReject={() => {
              runBulk('rejected');
            }}
            onClear={() => {
              setSelected(new Set());
            }}
          />
        ) : null}
      </div>
    </TooltipProvider>
  );
}
