'use client';

import { useRef, useSyncExternalStore } from 'react';

import { useSearchParams } from 'next/navigation';

import { Search } from 'lucide-react';

import { AgentRoster, type AgentSummary } from '@/app/agent-roster';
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

  function updateFilters(nextQuery: string, nextMode: string) {
    const url = new URL(window.location.href);
    if (nextQuery) url.searchParams.set('q', nextQuery);
    else url.searchParams.delete('q');
    if (nextMode === 'all') url.searchParams.delete('lifecycle');
    else url.searchParams.set('lifecycle', nextMode);
    window.history.replaceState(null, '', url);
    window.dispatchEvent(new Event('orbit-directory-filter'));
  }

  const needle = query.trim().toLowerCase();
  const filtered = agents.filter(
    (agent) =>
      (mode === 'all' || agent.lifecycle === mode) &&
      (agent.name.toLowerCase().includes(needle) || agent.mission.toLowerCase().includes(needle)),
  );
  return (
    <section className="surface directory-panel" aria-label="Agents">
      <div className="directory-filters">
        <label className="directory-search">
          <Search size={16} aria-hidden="true" />
          <Input
            ref={searchInput}
            type="search"
            placeholder="Search agents or missions…"
            aria-label="Search agents or missions"
            value={query}
            onChange={(e) => updateFilters(e.target.value, mode)}
          />
        </label>
        <Select value={mode} onValueChange={(value) => updateFilters(query, value)}>
          <SelectTrigger aria-label="Filter by lifecycle">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All lifecycles</SelectItem>
            {lifecycleStates.map((state) => (
              <SelectItem key={state} value={state}>
                {lifecycleLabels[state]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="directory-result">
        <span role="status">
          {filtered.length} {filtered.length === 1 ? 'agent' : 'agents'}
        </span>
        {(query || mode !== 'all') && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              updateFilters('', 'all');
              searchInput.current?.focus();
            }}
          >
            Clear filters
          </Button>
        )}
      </div>
      {filtered.length || !agents.length ? (
        <AgentRoster agents={filtered} />
      ) : (
        <div className="roster-empty">
          <h3>No matching agents</h3>
        </div>
      )}
    </section>
  );
}
