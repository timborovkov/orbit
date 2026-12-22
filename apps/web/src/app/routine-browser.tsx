'use client';

import type { ReactNode } from 'react';

import { useSearchParams } from 'next/navigation';

import { ArrowLeft } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { workspaceLocation } from '@/lib/agent-location';

export interface RoutineEntry {
  id: string;
  group: string;
  title: string;
  /** What it does next, or why it does nothing. */
  line: ReactNode;
  tone: 'on' | 'off' | 'problem';
  content: ReactNode;
}

function open(id: string | undefined) {
  const url = new URL(window.location.href);
  url.hash = '';
  url.searchParams.set('tab', 'routines');
  if (id) url.searchParams.set('routine', id);
  else url.searchParams.delete('routine');
  window.history.pushState(null, '', url);
}

/** The routines beside the one that is open. A phone shows one or the other. */
export function RoutineBrowser({ entries }: { entries: RoutineEntry[] }) {
  const requested = workspaceLocation(useSearchParams()).routine;
  const picked = entries.find((entry) => entry.id === requested);
  const shown = picked ?? entries.find((entry) => entry.tone !== 'off') ?? entries[0];
  return (
    <div className="routine-browser" data-picked={Boolean(picked)}>
      <nav aria-label="Routines">
        {[...Map.groupBy(entries, (entry) => entry.group)].map(([group, items]) => (
          <section key={group} aria-label={group}>
            <h3>{group}</h3>
            <ul role="list">
              {items.map((entry) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    data-tone={entry.tone}
                    aria-current={entry === shown ? 'true' : undefined}
                    onClick={() => {
                      open(entry.id);
                    }}
                  >
                    <span className="routine-dot" aria-hidden="true" />
                    <span>
                      <strong>{entry.title}</strong>
                      <small>{entry.line}</small>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
      <div className="routine-pane">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="routine-back"
          onClick={() => {
            open(undefined);
          }}
        >
          <ArrowLeft size={14} aria-hidden="true" /> All routines
        </Button>
        {shown.content}
      </div>
    </div>
  );
}
