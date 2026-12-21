'use client';

import { useEffect, useRef, useState } from 'react';

import { useSearchParams } from 'next/navigation';

import { Button } from '@/components/ui/button';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { Input } from '@/components/ui/input';

export function useLibraryFilter() {
  const params = useSearchParams();
  const [query, setQuery] = useState(() => params.get('q') ?? '');
  const [requestedUsage, setUsage] = useState(() => params.get('usage') ?? '');
  useEffect(() => {
    function restore() {
      const current = new URLSearchParams(window.location.search);
      setQuery(current.get('q') ?? '');
      setUsage(current.get('usage') ?? '');
    }
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);
  const usage = requestedUsage === 'attached' || requestedUsage === 'unused' ? requestedUsage : '';
  const words = query.toLowerCase().trim().split(/\s+/);

  function update(query: string, usage: string) {
    setQuery(query);
    setUsage(usage);
    const url = new URL(window.location.href);
    if (query) url.searchParams.set('q', query);
    else url.searchParams.delete('q');
    if (usage) url.searchParams.set('usage', usage);
    else url.searchParams.delete('usage');
    window.history.replaceState(null, '', url);
  }

  function matches(agentCount: number, fields: string[]) {
    if ((usage === 'attached' && !agentCount) || (usage === 'unused' && agentCount)) return false;
    const text = fields.join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  }

  return { query, usage, update, matches };
}

export function LibraryFilter({
  filter,
  label,
  shown,
  total,
}: {
  filter: ReturnType<typeof useLibraryFilter>;
  label: string;
  shown: number;
  total: number;
}) {
  const search = useRef<HTMLInputElement>(null);
  return (
    <search className="library-filter" aria-label={label}>
      <Input
        ref={search}
        aria-label={label}
        type="search"
        placeholder={label}
        value={filter.query}
        onChange={(e) => filter.update(e.target.value, filter.usage)}
      />
      <ChoiceSelect
        aria-label="Agent usage"
        className="w-auto"
        value={filter.usage}
        onValueChange={(value) => filter.update(filter.query, value)}
        options={[
          { value: '', label: 'All records' },
          { value: 'attached', label: 'Used by agents' },
          { value: 'unused', label: 'Unused' },
        ]}
      />
      <span role="status">
        {shown} of {total}
      </span>
      {(filter.query || filter.usage) && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            filter.update('', '');
            search.current?.focus();
          }}
        >
          Clear filters
        </Button>
      )}
    </search>
  );
}
