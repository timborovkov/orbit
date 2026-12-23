'use client';

import { useMemo, useRef, useState } from 'react';

import Link from 'next/link';

import { History } from 'lucide-react';

import { type FollowUpEvent, FollowUpHistory } from '@/app/follow-up-history';
import { Moment } from '@/app/moment';
import { ResearchActivity, type WebResearchActivity } from '@/app/research-activity';
import { RunContent } from '@/app/run-content';
import { SaveCaseForm } from '@/app/save-evaluation-case-form';
import { EmptyState } from '@/components/empty-state';
import { ExternalLink } from '@/components/external-link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { agentLinks } from '@/lib/agent-links';
import { runStatusLabel } from '@/lib/run-status';
import {
  defaultHistoryFilters,
  filterHistoryRuns,
  groupHistoryByDay,
  type HistoryFilters,
  type HistoryFilterStatus,
  historyPageForRunId,
  paginateHistoryRuns,
  sortHistoryRunsNewestFirst,
  uniqueHistorySources,
} from '@/lib/runtime/history-filters';
import type { AgentRunView } from '@/lib/server/run-queries';
import type { versionSummaries } from '@/lib/server/version-refs';
import { plainTextSnippet } from '@/lib/text/plain-snippet';

type WorkspaceVersions = Awaited<ReturnType<typeof versionSummaries>>;

const PAGE_SIZE = 20;

const statusOptions: { value: HistoryFilterStatus; label: string }[] = [
  { value: 'all', label: 'Any result' },
  ...(
    [
      'completed',
      'failed',
      'interrupted',
      'awaiting_approval',
      'running',
      'queued',
      'deferred',
    ] as const
  ).map((value) => ({ value, label: runStatusLabel(value) })),
];

export function HistoryWorkbench({
  agentId,
  history,
  versions,
  followUps,
  webResearch,
  focusRunId,
}: {
  agentId: string;
  history: AgentRunView[];
  versions: WorkspaceVersions;
  followUps: FollowUpEvent[];
  webResearch: WebResearchActivity;
  focusRunId?: string;
}) {
  const versionFor = (configurationId: string) =>
    versions.find((version) => version.id === configurationId)?.version ?? '—';
  const [filters, setFilters] = useState<HistoryFilters>(defaultHistoryFilters);
  // Parent remounts this workbench when focusRunId changes (see key=); land on that page.
  const [page, setPage] = useState(() => {
    const ordered = sortHistoryRunsNewestFirst(filterHistoryRuns(history, defaultHistoryFilters));
    return historyPageForRunId(ordered, focusRunId, PAGE_SIZE) ?? 1;
  });
  const sources = useMemo(() => uniqueHistorySources(history), [history]);
  const filtered = useMemo(
    () => sortHistoryRunsNewestFirst(filterHistoryRuns(history, filters)),
    [history, filters],
  );
  const paged = useMemo(() => paginateHistoryRuns(filtered, page, PAGE_SIZE), [filtered, page]);
  const groups = useMemo(() => groupHistoryByDay(paged.items), [paged.items]);

  function updateFilters(next: HistoryFilters) {
    setFilters(next);
    setPage(1);
  }

  return (
    <div className="activity-page">
      <section className="feed" aria-label="Older work">
        {history.length > 0 && (
          <RunFilters
            filters={filters}
            sources={sources}
            versions={versions}
            shown={filtered.length}
            total={history.length}
            updateFilters={updateFilters}
          />
        )}

        {!history.length && (
          <div className="group-surface">
            <EmptyState>No earlier work.</EmptyState>
          </div>
        )}
        {history.length > 0 && !filtered.length && (
          <div className="group-surface">
            <EmptyState>Nothing matches.</EmptyState>
          </div>
        )}

        {groups.map((group) => (
          <section key={group.dayKey} aria-label={group.label}>
            <h3 className="feed-day">{group.label}</h3>
            <ul className="group-surface feed-list" role="list">
              {group.runs.map((run) => (
                <li key={run.id}>
                  <PastWork
                    agentId={agentId}
                    run={run}
                    brief={versionFor(run.configurationId)}
                    webResearch={webResearch}
                    focused={run.id === focusRunId}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}

        {paged.totalPages > 1 ? (
          <nav className="history-pagination" aria-label="Run pages">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={paged.page <= 1}
              onClick={() => {
                setPage((current) => Math.max(1, current - 1));
              }}
            >
              Previous
            </Button>
            <span className="field-hint">
              Page {paged.page} of {paged.totalPages}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={paged.page >= paged.totalPages}
              onClick={() => {
                setPage((current) => Math.min(paged.totalPages, current + 1));
              }}
            >
              Next
            </Button>
          </nav>
        ) : null}
      </section>
      {followUps.length > 0 && <FollowUpHistory events={followUps} />}
    </div>
  );
}

/** One piece of work: what it was about and how it ended, with everything it did inside. */
function PastWork({
  agentId,
  run,
  brief,
  webResearch,
  focused,
}: {
  agentId: string;
  run: AgentRunView;
  brief: number | string;
  webResearch: WebResearchActivity;
  focused: boolean;
}) {
  const title = plainTextSnippet(run.sourceTitle, 100) || 'Untitled';
  const author = run.authorHandle ? plainTextSnippet(run.authorHandle, 40) : null;
  const failed = ['failed', 'interrupted'].includes(run.displayStatus);
  const tone =
    run.displayStatus === 'awaiting_approval' ? 'attention' : failed ? 'problem' : 'quiet';
  return (
    <details
      id={`run-${run.id}`}
      className="feed-item"
      open={focused ? true : undefined}
      data-origin={run.origin}
      data-channel={run.channel}
    >
      <summary>
        <History size={16} aria-hidden="true" />
        <span className="feed-line">
          <span className="feed-title">{title}</span>
          <span className="feed-text">{[run.channelName, author].filter(Boolean).join(' · ')}</span>
        </span>
        <span className="state-label" data-tone={tone}>
          {runStatusLabel(run.displayStatus)}
        </span>
        <span className="feed-when">
          <Moment at={run.createdAt.toISOString()} as="distance" />
        </span>
      </summary>
      <div className="feed-open">
        {run.replyRestriction && <p className="muted">{run.replyRestriction}</p>}
        <p className="feed-links">
          {run.displayStatus === 'awaiting_approval' && (
            <Link className="person-source-link" href={`/approvals?agent=${agentId}&run=${run.id}`}>
              Review what it wants to do
            </Link>
          )}
          {run.sourceHref && (
            <Link className="person-source-link" href={run.sourceHref}>
              {run.sourceLinkLabel}
            </Link>
          )}
          {run.externalSourceHref && (
            <ExternalLink className="person-source-link" href={run.externalSourceHref}>
              View original on {run.channelName}
            </ExternalLink>
          )}
          {run.personId && (
            <Link className="person-source-link" href={`/people/${run.personId}`}>
              View {run.channelName} author in People
            </Link>
          )}
          <Link className="person-source-link" href={agentLinks.chat(agentId, { run: run.id })}>
            Ask the agent about this
          </Link>
        </p>
        <RunContent
          run={run}
          interrupted={run.interrupted}
          preferDraftAnswer={run.preferDraftAnswer}
          sourceLabel={run.channelName}
        />
        <ResearchActivity
          agentId={agentId}
          libraries={webResearch.libraries}
          crawls={webResearch.crawls.filter((item) => item.runId === run.id)}
          citations={webResearch.citations.filter((item) => item.runId === run.id)}
        />
        <p className="muted">Worked with brief {brief}.</p>
        {run.status === 'completed' && (
          <div>
            <SaveCaseForm
              agentId={agentId}
              sourceKind="run"
              sourceId={run.id}
              defaultTitle={title.slice(0, 80)}
            />
          </div>
        )}
      </div>
    </details>
  );
}

function RunFilters({
  filters,
  sources,
  versions,
  shown,
  total,
  updateFilters,
}: {
  filters: HistoryFilters;
  sources: string[];
  versions: WorkspaceVersions;
  shown: number;
  total: number;
  updateFilters: (next: HistoryFilters) => void;
}) {
  const searchRef = useRef<HTMLInputElement>(null);
  return (
    <div className="history-filters" role="group" aria-label="Filter runs">
      <Input
        type="search"
        ref={searchRef}
        aria-label="Search runs"
        placeholder="Search by text or person"
        value={filters.query ?? ''}
        onChange={(event) => updateFilters({ ...filters, query: event.target.value })}
      />
      <Select
        value={filters.status}
        onValueChange={(value) => {
          updateFilters({ ...filters, status: value as HistoryFilterStatus });
        }}
      >
        <SelectTrigger aria-label="Filter by status" className="history-filter-control">
          <SelectValue placeholder="Status" />
        </SelectTrigger>
        <SelectContent>
          {statusOptions.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select
        value={filters.source}
        onValueChange={(value) => {
          updateFilters({ ...filters, source: value });
        }}
      >
        <SelectTrigger aria-label="Filter by source" className="history-filter-control">
          <SelectValue placeholder="Source" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Everywhere</SelectItem>
          {sources.map((source) => (
            <SelectItem key={source} value={source}>
              {source}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select
        value={filters.configurationId}
        onValueChange={(value) => {
          updateFilters({ ...filters, configurationId: value });
        }}
      >
        <SelectTrigger
          aria-label="Filter by configuration version"
          className="history-filter-control"
        >
          <SelectValue placeholder="Version" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">Any brief</SelectItem>
          {versions.map((version) => (
            <SelectItem key={version.id} value={version.id}>
              Brief version {version.version}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <span className="field-hint" role="status">
        {shown} of {total}
      </span>
      {(filters.query ||
        filters.status !== 'all' ||
        filters.source !== 'all' ||
        filters.configurationId !== 'all') && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            updateFilters(defaultHistoryFilters);
            searchRef.current?.focus();
          }}
        >
          Clear filters
        </Button>
      )}
    </div>
  );
}
