'use client';

import { useEffect, useId, useRef, useState } from 'react';

import { useSearchParams } from 'next/navigation';

import { useHydrated } from '@/app/use-hydrated';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export function WorkspaceTabs({
  items,
}: {
  items: {
    group: 'Setup' | 'Resources' | 'Operations';
    id: string;
    label: string;
    count?: number;
    content: React.ReactNode;
  }[];
}) {
  const prefix = useId();
  const hydrated = useHydrated();
  const groups = ['Setup', 'Resources', 'Operations'].map((label) => ({
    label,
    tasks: items.filter((item) => item.group === label),
  }));
  const [compact, setCompact] = useState(false);
  const openedHistoryRun = useRef<HTMLDetailsElement | null>(null);
  const search = useSearchParams();
  const historyRunId = search.get('run');
  const requestedTab = search.get('tab');
  const selected = historyRunId
    ? 'history'
    : (items.find((item) => item.id === requestedTab)?.id ?? items[0]?.id);

  function selectTab(id: string) {
    if (id === selected) return;
    const url = new URL(window.location.href);
    // Email and memory paging describe the server-loaded records in the mounted panels.
    // Keep them when switching tasks so a reload restores those same records.
    url.searchParams.delete('run');
    url.hash = '';
    url.searchParams.set('tab', id);
    openedHistoryRun.current = null;
    window.history.pushState(null, '', url);
  }

  useEffect(() => {
    if (!historyRunId) return;
    const run = document.getElementById(`run-${historyRunId}`);
    if (!(run instanceof HTMLDetailsElement) || openedHistoryRun.current === run) return;
    openedHistoryRun.current = run;
    run.open = true;
    run.scrollIntoView({ block: 'start' });
    run.querySelector('summary')?.focus({ preventScroll: true });
  }, [historyRunId, items]);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 600px)');
    const sync = () => {
      setCompact(media.matches);
    };
    sync();
    media.addEventListener('change', sync);
    return () => {
      media.removeEventListener('change', sync);
    };
  }, []);

  return (
    <>
      {compact ? (
        <div className="agent-tabs-compact">
          <label className="sr-only" htmlFor={`${prefix}-compact`}>
            Agent workspace section
          </label>
          <Select
            disabled={!hydrated}
            value={selected}
            onValueChange={(value) => {
              selectTab(value);
            }}
          >
            <SelectTrigger
              id={`${prefix}-compact`}
              className="agent-tabs-compact-trigger w-full"
              aria-label="Agent workspace section"
            >
              <SelectValue placeholder="Section" />
            </SelectTrigger>
            <SelectContent>
              {groups.map((group) => (
                <SelectGroup key={group.label}>
                  <SelectLabel className="task-group-label">{group.label}</SelectLabel>
                  {group.tasks.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.label}
                      {item.count !== undefined ? ` ${item.count}` : ''}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : (
        <div className="agent-tabs-shell">
          <div className="agent-tabs" role="tablist" aria-label="Agent workspace">
            {groups.map((group) => (
              <div className="task-group" key={group.label} role="presentation">
                <span className="task-group-label" aria-hidden="true">
                  {group.label}
                </span>
                <div className="task-choices" role="presentation">
                  {group.tasks.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      disabled={!hydrated}
                      id={`${prefix}-${item.id}-tab`}
                      aria-controls={`${prefix}-${item.id}`}
                      aria-selected={selected === item.id}
                      tabIndex={selected === item.id ? 0 : -1}
                      onClick={() => {
                        selectTab(item.id);
                      }}
                      onKeyDown={(event) => {
                        const index = items.indexOf(item);
                        let next: number;
                        if (event.key === 'ArrowRight') next = (index + 1) % items.length;
                        else if (event.key === 'ArrowLeft')
                          next = (index - 1 + items.length) % items.length;
                        else if (event.key === 'Home') next = 0;
                        else if (event.key === 'End') next = items.length - 1;
                        else return;
                        event.preventDefault();
                        const target = items[next];
                        selectTab(target.id);
                        document.getElementById(`${prefix}-${target.id}-tab`)?.focus();
                      }}
                    >
                      {item.label}
                      {item.count !== undefined && <span className="tab-count">{item.count}</span>}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {items.map((item) => (
        <div
          key={item.id}
          className="workspace-tab-panel"
          id={`${prefix}-${item.id}`}
          role="tabpanel"
          aria-labelledby={compact ? `${prefix}-compact` : `${prefix}-${item.id}-tab`}
          hidden={selected !== item.id}
        >
          {item.content}
        </div>
      ))}
    </>
  );
}
