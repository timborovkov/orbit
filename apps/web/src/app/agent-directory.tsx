'use client';

import { useRef, useSyncExternalStore } from 'react';

import { useSearchParams } from 'next/navigation';

import { Bot, Search } from 'lucide-react';

import { AgentRoster, type AgentSummary } from '@/app/agent-roster';
import { EmptyState } from '@/components/empty-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { lifecycleLabels, lifecycleStates } from '@/lib/lifecycle';

/** Fewer than this are found faster by looking than by filtering. */
const manyAgents = 6;

const needsAttention = (agent: AgentSummary) =>
  agent.pendingApprovals > 0 ||
  agent.recentFailures > 0 ||
  agent.problem !== null ||
  agent.xReconnect !== null;

function subscribeToFilters(onChange: () => void) {
  window.addEventListener('orbit-directory-filter', onChange);
  window.addEventListener('popstate', onChange);
  return () => {
    window.removeEventListener('orbit-directory-filter', onChange);
    window.removeEventListener('popstate', onChange);
  };
}

function readFilters() {
  return window.location.search.slice(1);
}

export function AgentDirectory({ agents }: { agents: AgentSummary[] }) {
  const searchInput = useRef<HTMLInputElement>(null);
  const routeParams = useSearchParams();
  // A controlled search field must see each keystroke synchronously, even while
  // the router is still transitioning to the previous query string.
  const search = useSyncExternalStore(subscribeToFilters, readFilters, () =>
    routeParams.toString(),
  );
  const params = new URLSearchParams(search);
  const query = params.get('q') ?? '';
  const mode = lifecycleStates.find((state) => state === params.get('lifecycle')) ?? 'all';
  const attentionOnly = params.get('attention') === '1';
  const attentionCount = agents.filter(needsAttention).length;

  function updateFilters(nextQuery: string, nextMode: string, nextAttention = attentionOnly) {
    const url = new URL(window.location.href);
    if (nextQuery) url.searchParams.set('q', nextQuery);
    else url.searchParams.delete('q');
    if (nextMode === 'all') url.searchParams.delete('lifecycle');
    else url.searchParams.set('lifecycle', nextMode);
    if (nextAttention) url.searchParams.set('attention', '1');
    else url.searchParams.delete('attention');
    window.history.replaceState(null, '', url);
    window.dispatchEvent(new Event('orbit-directory-filter'));
  }

  const needle = query.trim().toLowerCase();
  const filtered = agents.filter(
    (agent) =>
      (mode === 'all' || agent.lifecycle === mode) &&
      (!attentionOnly || needsAttention(agent)) &&
      (agent.name.toLowerCase().includes(needle) || agent.mission.toLowerCase().includes(needle)),
  );
  const filtering = Boolean(query) || mode !== 'all' || attentionOnly;
  if (!agents.length)
    return (
      <div className="group-surface">
        <EmptyState icon={<Bot size={26} />} title="No agents yet">
          Create one and tell it what you want done. It practises first, so nothing goes out until
          you say so.
        </EmptyState>
      </div>
    );
  return (
    <section aria-label="Agents">
      {(agents.length >= manyAgents || filtering) && (
        <div className="directory-filters">
          <label className="directory-search">
            <Search size={16} aria-hidden="true" />
            <Input
              ref={searchInput}
              type="search"
              placeholder="Search by name or job"
              aria-label="Search agents"
              value={query}
              onChange={(e) => updateFilters(e.target.value, mode)}
            />
          </label>
          <Select value={mode} onValueChange={(value) => updateFilters(query, value)}>
            <SelectTrigger aria-label="Filter by status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Any status</SelectItem>
              {lifecycleStates.map((state) => (
                <SelectItem key={state} value={state}>
                  {lifecycleLabels[state]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            aria-pressed={attentionOnly}
            disabled={!attentionCount && !attentionOnly}
            onClick={() => {
              updateFilters(query, mode, !attentionOnly);
            }}
          >
            Needs you
            <span className="directory-attention-count">{attentionCount}</span>
          </Button>
          {filtering && (
            <Button
              variant="ghost"
              onClick={() => {
                updateFilters('', 'all', false);
                searchInput.current?.focus();
              }}
            >
              Clear filters
            </Button>
          )}
          <span className="sr-only" role="status">
            {filtered.length} {filtered.length === 1 ? 'agent' : 'agents'}
          </span>
        </div>
      )}
      <div className="group-surface">
        {filtered.length ? (
          <AgentRoster agents={filtered} />
        ) : (
          <EmptyState>No agent matches.</EmptyState>
        )}
      </div>
    </section>
  );
}
