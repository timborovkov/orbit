'use client';

import { useId, useMemo, useRef, useState, useTransition } from 'react';

import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { ChevronDown, Ellipsis, Inbox } from 'lucide-react';

import { reviewProposalsBulk } from '@/actions/policy';
import { DecisionContent } from '@/app/decision-content';
import { Moment } from '@/app/moment';
import { DecisionCard } from '@/components/decision-card';
import { EmptyState } from '@/components/empty-state';
import { Segment } from '@/components/segment';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceSelect } from '@/components/ui/choice-select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { agentLinks } from '@/lib/agent-links';
import { clarifyApprovalError } from '@/lib/approvals/block-reason';
import { describeRequest } from '@/lib/approvals/request-text';
import { approvalReviewLimit } from '@/lib/approvals/rules';
import type { ApprovalItem } from '@/lib/server/approval-queries';

const keyFor = (item: ApprovalItem) => `${item.agentId}:${item.id}`;

const outcomes = { approved: 'Approved', rejected: 'Rejected', expired: 'Expired' } as const;

function outcomeOf(item: ApprovalItem) {
  if (item.reviewNote === 'expired') return 'expired';
  return item.status === 'approved' ? 'approved' : 'rejected';
}

function DecidedRow({ item }: { item: ApprovalItem }) {
  const outcome = outcomeOf(item);
  const origin = agentLinks.origin(item.agentId, item);
  return (
    <li>
      <details className="decided">
        <summary>
          <h3>
            {item.agentName} wanted to {describeRequest(item)}
          </h3>
          <span className="decided-outcome" data-outcome={outcome}>
            {outcomes[outcome]}
          </span>
          <Moment at={new Date(item.reviewedAt ?? item.createdAt).toISOString()} as="distance" />
          <ChevronDown className="disclosure-chevron" size={16} aria-hidden="true" />
        </summary>
        <div className="decided-body">
          <DecisionContent item={item} />
          <p className="decided-by">
            {item.reviewedBy && <span>Decided by {item.reviewedBy}</span>}
            <Link href={agentLinks.today(item.agentId)}>Open {item.agentName}</Link>
            {origin && <Link href={origin}>See how it got here</Link>}
          </p>
        </div>
      </details>
    </li>
  );
}

function Decided({ items }: { items: ApprovalItem[] }) {
  const search = useRef<HTMLInputElement>(null);
  const [outcome, setOutcome] = useState('all');
  const [query, setQuery] = useState('');
  const words = query.trim().toLowerCase().split(/\s+/);
  const matches = items.filter((item) => {
    if (outcome !== 'all' && outcomeOf(item) !== outcome) return false;
    const text = [
      item.agentName,
      describeRequest(item),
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
  if (!items.length)
    return (
      <div className="group-surface">
        <EmptyState>What you approve or reject is kept here.</EmptyState>
      </div>
    );
  return (
    <>
      <div className="decided-filters" role="group" aria-label="Filter decisions">
        <Input
          type="search"
          ref={search}
          aria-label="Search decisions"
          placeholder="Search by agent, person or action"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ChoiceSelect
          aria-label="Outcome"
          className="w-auto"
          value={outcome}
          onValueChange={setOutcome}
          options={[
            { value: 'all', label: 'Any outcome' },
            ...Object.entries(outcomes).map(([value, label]) => ({ value, label })),
          ]}
        />
        {(query || outcome !== 'all') && (
          <Button
            variant="ghost"
            onClick={() => {
              setQuery('');
              setOutcome('all');
              search.current?.focus();
            }}
          >
            Clear filters
          </Button>
        )}
      </div>
      <p className="sr-only" role="status">
        {matches.length} of {items.length} decisions
      </p>
      <div className="group-surface">
        {matches.length ? (
          <ul className="decided-list" role="list" aria-label="Decisions">
            {matches.map((item) => (
              <DecidedRow key={item.id} item={item} />
            ))}
          </ul>
        ) : (
          <EmptyState>No decision matches.</EmptyState>
        )}
      </div>
    </>
  );
}

/** Several requests decided together, as far as one review allows. */
function useBulkReview(items: ApprovalItem[]) {
  const router = useRouter();
  const { toast } = useToast();
  const [selecting, setSelecting] = useState(false);
  const [chosen, setChosen] = useState(() => new Set<string>());
  const [error, setError] = useState('');
  const [pending, startTransition] = useTransition();
  // A private message is only decided in its conversation.
  const keys = useMemo(
    () => items.filter((item) => item.actionType !== 'x_dm.reply').map(keyFor),
    [items],
  );
  // Requests that left the page meanwhile no longer count.
  const selected = new Set(keys.filter((key) => chosen.has(key)));
  const limit = Math.min(approvalReviewLimit, keys.length);

  function stop() {
    setSelecting(false);
    setChosen(new Set());
    setError('');
  }
  function review(decision: 'approved' | 'rejected') {
    const form = new FormData();
    form.set('decision', decision);
    for (const key of selected) form.append('selection', key);
    startTransition(async () => {
      setError('');
      try {
        const result = await reviewProposalsBulk(form);
        const message = result.error
          ? clarifyApprovalError(result.error)
          : (result.message ?? 'Decisions saved');
        if (result.error || message.includes('failed')) setError(message);
        else toast(message);
        if (!result.error) setChosen(new Set());
        startTransition(() => {
          router.refresh();
        });
      } catch {
        setError('Your decisions could not be saved. Check your connection and try again.');
      }
    });
  }
  return {
    selecting,
    selected,
    limit,
    total: keys.length,
    full: selected.size >= limit,
    error,
    pending,
    start: () => setSelecting(true),
    stop,
    review,
    choose(key: string, on: boolean) {
      const next = new Set(selected);
      if (!on) next.delete(key);
      else if (next.size < limit) next.add(key);
      setChosen(next);
    },
    chooseAll(on: boolean) {
      setChosen(new Set(on ? keys.slice(0, limit) : []));
    },
  };
}
type BulkReview = ReturnType<typeof useBulkReview>;

function BulkBar({
  bulk,
  blockedByEdits,
  globalPaused,
}: {
  bulk: BulkReview;
  blockedByEdits: boolean;
  globalPaused: boolean;
}) {
  const allId = useId();
  const { selected, limit, total, pending, error } = bulk;
  const off = pending || blockedByEdits || !selected.size;
  return (
    <section className="bulk-bar" aria-label="Decide several at once">
      {(error || blockedByEdits) && (
        <p role="alert" className="form-error">
          {error || 'Finish or cancel your edits first.'}
        </p>
      )}
      <Checkbox
        id={allId}
        checked={bulk.full ? true : selected.size ? 'indeterminate' : false}
        disabled={pending}
        onCheckedChange={(value) => {
          bulk.chooseAll(value === true);
        }}
      />
      <label htmlFor={allId}>
        {selected.size
          ? `${selected.size} selected`
          : total > limit
            ? `Select up to ${limit}`
            : 'Select all'}
      </label>
      <div>
        <Button
          type="button"
          size="sm"
          disabled={off || globalPaused}
          onClick={() => {
            bulk.review('approved');
          }}
        >
          {pending ? 'Working…' : 'Approve'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="decision-reject"
          disabled={off}
          onClick={() => {
            bulk.review('rejected');
          }}
        >
          Reject
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={bulk.stop}>
          Done
        </Button>
      </div>
    </section>
  );
}

function Waiting({
  items,
  globalPaused,
  bulk,
}: {
  items: ApprovalItem[];
  globalPaused: boolean;
  bulk: BulkReview;
}) {
  const [editing, setEditing] = useState(() => new Set<string>());
  if (!items.length)
    return (
      <div className="group-surface">
        <EmptyState icon={<Inbox size={24} />} title="Nothing is waiting for you">
          When an agent needs your yes before it acts, the request appears here.
        </EmptyState>
      </div>
    );
  return (
    <>
      <ul
        className="group-surface decision-list"
        role="list"
        aria-label="Requests waiting for you"
        data-decisions
        tabIndex={-1}
      >
        {items.map((item) => {
          const key = keyFor(item);
          const chosen = bulk.selected.has(key);
          return (
            <li key={item.id}>
              <DecisionCard
                item={item}
                globalPaused={globalPaused}
                select={
                  bulk.selecting &&
                  item.actionType !== 'x_dm.reply' && (
                    <Checkbox
                      checked={chosen}
                      disabled={bulk.pending || (bulk.full && !chosen)}
                      aria-label={`Select: ${item.agentName} wants to ${describeRequest(item)}`}
                      onCheckedChange={(value) => {
                        bulk.choose(key, value === true);
                      }}
                    />
                  )
                }
                onEditing={(on) => {
                  setEditing((current) => {
                    const next = new Set(current);
                    if (on) next.add(key);
                    else next.delete(key);
                    return next;
                  });
                }}
              />
            </li>
          );
        })}
      </ul>
      {bulk.selecting && (
        <BulkBar
          bulk={bulk}
          globalPaused={globalPaused}
          blockedByEdits={[...bulk.selected].some((key) => editing.has(key))}
        />
      )}
    </>
  );
}

function AgentFilter({
  agents,
  agentId,
  runId,
}: {
  agents: { id: string; name: string }[];
  agentId?: string;
  runId?: string;
}) {
  const router = useRouter();
  return (
    <ChoiceSelect
      aria-label="Agent"
      className="w-auto"
      value={agentId ?? 'all'}
      onValueChange={(next) => {
        const params = new URLSearchParams();
        if (next !== 'all') params.set('agent', next);
        if (runId) params.set('run', runId);
        router.push(params.size ? `/approvals?${params.toString()}` : '/approvals');
      }}
      options={[
        { value: 'all', label: 'All agents' },
        ...agents.map(({ id, name }) => ({ value: id, label: name })),
      ]}
    />
  );
}

/** One queue of requests to read and decide, with what was decided behind it. */
export function ApprovalsInbox({
  items,
  pendingCount,
  globalPaused,
  agents,
  agentId,
  runId,
}: {
  items: ApprovalItem[];
  pendingCount: number;
  globalPaused: boolean;
  agents: { id: string; name: string }[];
  /** Shows the requests of one agent, or from one piece of its work. */
  agentId?: string;
  runId?: string;
}) {
  const waiting = useMemo(() => items.filter(({ status }) => status === 'pending'), [items]);
  const decided = useMemo(() => items.filter(({ status }) => status !== 'pending'), [items]);
  const [view, setView] = useState<'waiting' | 'decided'>(
    !waiting.length && decided.length && runId ? 'decided' : 'waiting',
  );
  const bulk = useBulkReview(waiting);
  return (
    <>
      <div className="approvals-bar">
        <Segment
          label="Which requests to show"
          value={view}
          options={[
            { value: 'waiting', label: pendingCount ? `Waiting ${pendingCount}` : 'Waiting' },
            { value: 'decided', label: 'Decided' },
          ]}
          onChange={(next) => {
            bulk.stop();
            setView(next);
          }}
        />
        {agents.length > 1 && <AgentFilter agents={agents} agentId={agentId} runId={runId} />}
        {view === 'waiting' && bulk.total > 1 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon" aria-label="More for this list">
                <Ellipsis size={18} aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="library-menu">
              <DropdownMenuItem onSelect={bulk.start}>Decide several at once</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {runId && (
        <p className="approvals-scope">
          Only requests from one piece of work.{' '}
          <Link href={agentId ? `/approvals?agent=${agentId}` : '/approvals'}>Show all</Link>
        </p>
      )}
      {view === 'waiting' ? (
        <>
          <Waiting items={waiting} globalPaused={globalPaused} bulk={bulk} />
          {pendingCount > waiting.length && (
            <p className="approvals-scope">
              The newest {waiting.length} are shown. The others follow as you decide.
            </p>
          )}
        </>
      ) : (
        <Decided items={decided} />
      )}
    </>
  );
}
